import type { GameSettings } from './game-settings';
import { microphoneConstraints, microphoneErrorMessage, stopMicrophone } from './microphone';

interface MicrophoneTest {
  audio: AudioContext;
  stream?: MediaStream;
  frame?: number;
}

export function installMicrophoneSettings(fields: HTMLFieldSetElement, getSettings: () => GameSettings) {
  const select = fields.querySelector<HTMLSelectElement>('[name="microphoneDeviceId"]')!;
  const defaultOption = select.options[0];
  const gain = fields.querySelector<HTMLInputElement>('[name="microphoneGain"]')!;
  const button = fields.querySelector<HTMLButtonElement>('#game-microphone-test')!;
  const meter = fields.querySelector<HTMLMeterElement>('#game-microphone-level')!;
  const status = fields.querySelector<HTMLElement>('#game-microphone-status')!;
  const devices = navigator.mediaDevices;
  const canTest = typeof devices?.getUserMedia === 'function' && typeof AudioContext === 'function';
  let open = false;
  let deviceId = getSettings().microphoneDeviceId;
  let inputs: MediaDeviceInfo[] = [];
  let refreshId = 0;
  let test: MicrophoneTest | undefined;

  select.disabled = !devices?.enumerateDevices;
  button.disabled = !canTest;

  function showStatus(text = ''): void {
    status.hidden = !text;
    status.textContent = text;
  }

  function renderOptions(): void {
    const options = inputs.map((input, index) => new Option(input.label || `Микрофон ${index + 1}`, input.deviceId));
    if (deviceId && !options.some((option) => option.value === deviceId)) {
      const label = inputs.some((input) => input.label) ? 'Выбранный микрофон недоступен' : 'Выбранный микрофон';
      options.push(new Option(label, deviceId));
    }
    select.replaceChildren(defaultOption, ...options);
    select.value = deviceId;
  }

  async function refreshInputs(): Promise<void> {
    if (!open || document.hidden || !devices?.enumerateDevices) return;
    const request = ++refreshId;
    try {
      const list = await devices.enumerateDevices();
      if (!open || request !== refreshId) return;
      inputs = list.filter((input) => input.kind === 'audioinput' && input.deviceId && input.deviceId !== 'default');
      renderOptions();
    } catch { /* Leave the last known list available when enumeration fails. */ }
  }

  function stopTest(text = ''): void {
    const previous = test;
    test = undefined;
    if (previous?.frame !== undefined) cancelAnimationFrame(previous.frame);
    stopMicrophone(previous?.stream);
    if (previous) void previous.audio.close().catch(() => undefined);
    meter.hidden = true;
    meter.value = 0;
    button.textContent = 'Проверить микрофон';
    showStatus(text);
  }

  async function startTest(): Promise<void> {
    if (!open || !canTest || document.hidden) return;
    const selected = deviceId;
    let active: MicrophoneTest | undefined;
    try {
      const audio = new AudioContext();
      const current: MicrophoneTest = { audio };
      active = current;
      test = current;
      button.textContent = 'Остановить проверку';
      showStatus('Подключение микрофона…');
      const resumed = audio.resume().then(() => true, () => false);
      const stream = await devices.getUserMedia(microphoneConstraints(selected));
      if (test !== current) {
        stopMicrophone(stream);
        return;
      }
      current.stream = stream;
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (test === current) stopTest('Микрофон отключён.');
        }, { once: true });
      }
      void refreshInputs();
      const ready = await resumed;
      if (test !== current) return;
      if (!ready) throw new Error('Audio context did not resume');
      const analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      function showLevel(): void {
        analyser.getFloatTimeDomainData(samples);
        let peak = 0;
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
        meter.value = Math.min(1, peak * gain.valueAsNumber);
        current.frame = requestAnimationFrame(showLevel);
      }
      meter.hidden = false;
      showStatus('Говорите в микрофон. Уровень виден только вам.');
      showLevel();
    } catch (error) {
      if (test === active) stopTest(microphoneErrorMessage(error, selected));
    }
  }

  button.addEventListener('click', () => {
    if (test) stopTest();
    else void startTest();
  });
  devices?.addEventListener('devicechange', refreshInputs);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && test) stopTest();
    else void refreshInputs();
  });
  window.addEventListener('pagehide', () => stopTest());

  renderOptions();
  return {
    display() {
      const selected = getSettings().microphoneDeviceId;
      if (selected === deviceId) return;
      deviceId = selected;
      if (canTest) stopTest();
      renderOptions();
    },
    open() {
      if (open) return;
      open = true;
      if (!canTest) showStatus('Проверка микрофона недоступна в этом браузере.');
      void refreshInputs();
    },
    close() {
      if (!open) return;
      open = false;
      refreshId++;
      stopTest();
    },
  };
}
