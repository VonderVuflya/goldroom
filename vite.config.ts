import { defineConfig, type Plugin } from 'vite';

function xashWebGLDrawRange(): Plugin {
  const original = 'var _glDrawRangeElements = (mode, start, end, count, type, indices) => { _glDrawElements(mode, count, type, indices); };';
  const patched = `var _glDrawRangeElements = (mode, start, end, count, type, indices) => {
    if (!GLctx.currentElementArrayBufferBinding || count <= 0) {
      _glDrawElements(mode, count, type, indices);
      return;
    }
    GL.preDrawHandleClientVertexAttribBindings(end + 1);
    GLctx.drawElements(mode, count, type, indices);
    GL.postDrawHandleClientVertexAttribBindings();
  };`;

  return {
    name: 'xash-webgl-draw-range',
    enforce: 'pre',
    config: () => ({ optimizeDeps: { exclude: ['xash3d-fwgs'] } }),
    transform(code, id) {
      if (!id.split('?')[0].endsWith('/xash3d-fwgs/dist/generated/xash.js')) return;
      if (!code.includes(original)) this.error('The Xash WebGL draw-range patch needs updating.');
      // Emscripten cannot infer the vertex count from a bound GPU index buffer.
      // Use the range from Xash to upload any attributes stored in WASM memory.
      return { code: code.replace(original, patched), map: null };
    },
  };
}

export default defineConfig({
  root: './src/client',
  base: './',
  plugins: [xashWebGLDrawRange()],
});
