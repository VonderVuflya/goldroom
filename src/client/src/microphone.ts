export function microphoneConstraints(deviceId: string): MediaStreamConstraints {
  const audio: MediaTrackConstraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true };
  if (deviceId) audio.deviceId = { exact: deviceId };
  return { audio };
}

export function stopMicrophone(stream?: MediaStream): void {
  stream?.getTracks().forEach((track) => track.stop());
}

export function microphoneErrorMessage(error: unknown, deviceId: string): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return 'Разрешите доступ к микрофону в браузере.';
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
      return deviceId ? 'Выбранный микрофон недоступен. Выберите другой микрофон.' : 'Микрофон не найден.';
    }
  }
  return 'Не удалось включить микрофон.';
}
