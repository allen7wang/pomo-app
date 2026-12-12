import { soundURL } from './sound.mjs';

const localSound = { id: 'soft-noise', name: '轻柔底噪', local: true };
export const audioDirectory = '../qishi-meditation-web/audio/';
const lastKey = 'habitica-pomodoro-web:qishi-last';

export function randomPreset(presets, excludingId) {
  if (!presets?.length) return null;
  const pool = excludingId && presets.length > 1
    ? presets.filter(preset => preset.id !== excludingId)
    : presets;
  return pool[Math.floor(Math.random() * pool.length)] ?? null;
}

export function trackGain(trackVolume, userVolume) {
  const user = Math.min(1, Math.max(0, Number(userVolume) || 0));
  const track = Number(trackVolume);
  return Math.min(1, Math.max(0, (Number.isFinite(track) ? track / 100 : 0) * user));
}

export function audioURL(file, pageURL) {
  return new URL(`${audioDirectory}${encodeURIComponent(file)}`, pageURL).href;
}

export function createAmbient({ presets, localOnly = false, pageURL, createAudio, remember, recall, onFallback = () => {} }) {
  let players = [];
  let scene = null;
  let sessionId = null;
  let pending = false;
  let paused = false;
  let sceneVolume = 0;
  let previewPlayers = [];
  let previewTimer = 0;
  const memory = remember ?? (id => { try { sessionStorage.setItem(lastKey, id); } catch { /* private mode */ } });
  const remembered = recall ?? (() => { try { return sessionStorage.getItem(lastKey); } catch { return null; } });

  function release(list) {
    for (const audio of list) {
      audio.pause();
      audio.removeAttribute('src');
      try { audio.load(); } catch { /* already detached */ }
    }
  }

  function playTracks(tracks, volume, owner, isPreview) {
    const failed = new Set();
    function attach(url, ratio, local) {
      const audio = createAudio();
      audio.preload = 'auto';
      audio.loop = true;
      audio.trackVolume = ratio;
      audio.volume = trackGain(ratio, isPreview ? volume : sceneVolume);
      owner.push(audio);
      audio.addEventListener('error', () => {
        if (!owner.includes(audio) || (isPreview ? previewPlayers : players) !== owner) return;
        if (local) {
          if (!isPreview) scene = null;
          onFallback(null, isPreview);
          return;
        }
        failed.add(audio);
        if (failed.size !== tracks.length) return;
        release(owner.splice(0));
        if (!isPreview) scene = localSound;
        onFallback(localSound, isPreview);
        attach(soundURL('Soft Noise.wav', pageURL), 100, true);
      });
      audio.src = url;
      if (isPreview || !paused) audio.play().catch(() => {});
    }
    if (localOnly) return attach(soundURL('Soft Noise.wav', pageURL), 100, true);
    for (const track of tracks) attach(audioURL(track.file, pageURL), track.volume, false);
  }

  function stopScene() {
    release(players.splice(0));
    players = [];
    scene = null;
    sessionId = null;
    pending = false;
    paused = false;
  }

  function startScene(volume) {
    sceneVolume = volume;
    const preset = localOnly ? localSound : randomPreset(presets, remembered());
    if (!preset) return null;
    stopScene();
    scene = preset;
    paused = false;
    pending = true;
    playTracks(preset.tracks, volume, players, false);
    memory(preset.id);
    return preset;
  }

  function stopPreview() {
    clearTimeout(previewTimer);
    release(previewPlayers.splice(0));
    previewPlayers = [];
  }

  return {
    get scene() { return scene; },
    prepare(intent) {
      if (!intent.enabled) return stopScene();
      if (intent.running) {
        if (sessionId && sessionId === intent.sessionId && players.length) {
          paused = false;
          for (const audio of players) audio.play().catch(() => {});
          return scene;
        }
        return startScene(intent.volume);
      }
      if (intent.sessionId && (sessionId === intent.sessionId || pending)) {
        paused = true;
        for (const audio of players) audio.pause();
        return scene;
      }
      stopScene();
      return null;
    },
    reconcile(intent) {
      sceneVolume = intent.volume;
      if (!intent.enabled || intent.phase !== 'focus') return stopScene();
      if (intent.running) {
        if (pending || sessionId === intent.sessionId) {
          sessionId = intent.sessionId;
          pending = false;
          for (const audio of players) {
            audio.volume = trackGain(audio.trackVolume, intent.volume);
            if (paused) audio.play().catch(() => {});
          }
          paused = false;
          return scene;
        }
        return startScene(intent.volume);
      }
      if (intent.sessionId && (sessionId === intent.sessionId || pending)) {
        sessionId = intent.sessionId;
        pending = false;
        paused = true;
        for (const audio of players) audio.pause();
        return scene;
      }
      stopScene();
      return null;
    },
    setVolume(volume) {
      sceneVolume = volume;
      for (const audio of players) audio.volume = trackGain(audio.trackVolume, volume);
    },
    preview(volume) {
      stopPreview();
      const preset = localOnly ? localSound : randomPreset(presets, null);
      if (!preset) return null;
      playTracks(preset.tracks, volume, previewPlayers, true);
      previewTimer = setTimeout(stopPreview, 4000);
      return preset;
    },
    stopPreview,
    stop() { stopScene(); },
  };
}
