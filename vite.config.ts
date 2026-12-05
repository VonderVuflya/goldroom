import { defineConfig, type Plugin } from 'vite';

function xashBrowserRuntime(): Plugin {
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
    name: 'xash-browser-runtime',
    enforce: 'pre',
    config: () => ({ optimizeDeps: { exclude: ['xash3d-fwgs'] } }),
    transform(code, id) {
      if (!id.split('?')[0].endsWith('/xash3d-fwgs/dist/generated/xash.js')) return;
      if (!code.includes(original)) this.error('The Xash WebGL draw-range patch needs updating.');
      // Emscripten cannot infer the vertex count from a bound GPU index buffer.
      // Use the range from Xash to upload any attributes stored in WASM memory.
      let result = code.replace(original, patched);
      // The pinned SDL backend opens its capture device at game startup. Goldroom
      // owns microphone access so browser permission is first requested on V.
      // Keep SDL playback and the OpenAL function signature table intact.
      const captureHooks: Array<[RegExp, string]> = [
        [/777690: \(\) => \{[^]*?(?=, 777924:)/, '777690: () => false'],
        [/778544: \(\$0, \$1, \$2, \$3\) => \{[^]*?(?=, 780237:)/, '778544: () => {}'],
        [/var _alcCaptureOpenDevice = [^]*?(?=\s*_alcCaptureOpenDevice\.sig =)/,
          'var _alcCaptureOpenDevice = () => { AL.alcErr = 40965; return 0; };'],
      ];
      for (const [hook, replacement] of captureHooks) {
        if (!hook.test(result)) this.error('The Xash microphone integration needs updating.');
        result = result.replace(hook, replacement);
      }
      const relocateClient = 'moduleExports = relocateExports(instance.exports, memoryBase);';
      if (!result.includes(relocateClient)) this.error('The Xash client callback integration needs updating.');
      result = result.replace(relocateClient, `${relocateClient}
        if (Module["installGoldroomUserMessages"] && libName.split("/").at(-1) === "client_emscripten_wasm32.wasm") {
          // Use the relocated table entry. The secured client API F obtains its
          // Initialize pointer from GOT.func and bypasses a JS export wrapper.
          const initialize = getFunctionAddress(moduleExports.Initialize);
          const redraw = getFunctionAddress(moduleExports.HUD_Redraw);
          if (!initialize) throw new Error("Could not find the Xash client Initialize callback.");
          Module["installGoldroomUserMessages"]({
            heap: () => HEAPU8,
            tableEntry: getWasmTableEntry,
            replaceFunction: (index, callback, signature) => {
              setWasmTableEntry(index, convertJsFunctionToWasm(callback, signature));
            },
            addFunction,
            stackSave,
            stackRestore,
            stackAlloc,
          }, initialize, redraw, { memoryBase, tableBase, memorySize: metadata.memorySize, tableSize: metadata.tableSize });
        }`);
      return { code: result, map: null };
    },
  };
}

export default defineConfig({
  root: './src/client',
  base: './',
  plugins: [xashBrowserRuntime()],
});
