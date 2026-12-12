// A presentation preference, independent of timer, account, backup and sync state.
const key = 'pomo-web:focus-scene:v1';
const scenes = [
  { id: 'forest', name: '山林暮色' },
  { id: 'lake', name: '晨光湖畔' },
  { id: 'night', name: '星夜远山' },
];
const sceneFor = id => scenes.find(scene => scene.id === id) ?? scenes[0];
let saved = scenes[0];
let editor;

function readScene() {
  try {
    return sceneFor(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function apply(scene) {
  document.body.dataset.focusScene = scene.id;
  const button = document.querySelector('[data-action="scene"]');
  if (button) button.title = `专注场景 · ${scene.name}`;
}

function refreshScene() {
  const latest = readScene();
  if (!latest) return;
  const changed = latest !== saved;
  saved = latest;
  if (!editor) apply(saved);
  else if (changed) editor.sync(saved);
}

function onStorage(event) {
  if (event.key === key || event.key === null) refreshScene();
}

export function initScene() {
  saved = readScene() ?? saved;
  apply(saved);
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', refreshScene);
}

// Reuse the app's native modal. No preference is written until form submission.
export function openSceneDialog(dialog, announce = () => {}) {
  if (dialog.open || editor) return;
  const current = readScene();
  saved = current ?? saved;
  apply(saved);
  dialog.classList.remove('wide');
  dialog.innerHTML = `<div class="panel-heading">
    <h2 id="dialog-title">专注场景</h2>
    <button type="button" class="icon-button" aria-label="关闭" data-dismiss-scene>
      <svg class="icon" aria-hidden="true"><use href="#i-close"></use></svg>
    </button>
  </div>
  <form class="scene-picker">
    <div class="scene-preview" aria-hidden="true"><span></span></div>
    <fieldset aria-label="选择专注场景">
      ${scenes.map(scene => `<label>
        <span class="scene-sample" data-scene-art="${scene.id}" aria-hidden="true"></span>
        <span class="scene-choice"><input type="radio" name="scene" value="${scene.id}"${scene === saved ? ' checked autofocus' : ''}>${scene.name}</span>
      </label>`).join('')}
    </fieldset>
    <p class="scene-status" role="status"></p>
    <div class="form-foot">
      <p class="form-error" role="alert"></p>
      <div class="form-actions">
        <button class="button button-quiet" type="button" data-dismiss-scene>取消</button>
        <button class="button button-primary" type="submit">保存场景</button>
      </div>
    </div>
  </form>`;

  const form = dialog.querySelector('form');
  const radios = form.elements.namedItem('scene');
  const feedback = form.querySelector('.scene-status');
  const error = form.querySelector('.form-error');
  const preview = form.querySelector('.scene-preview span');
  const clock = document.querySelector('#clock');
  const showTime = () => {
    preview.textContent = clock.textContent;
    preview.toggleAttribute('data-long', clock.textContent.length > 5);
  };
  const observer = new MutationObserver(showTime);
  showTime();
  observer.observe(clock, { childList: true, characterData: true, subtree: true });

  function describe() {
    const scene = sceneFor(radios.value);
    feedback.textContent = scene === saved
      ? '选中即可预览，保存后仅在本机浏览器生效。计时和声音保持不变。'
      : `正在预览「${scene.name}」。取消后将恢复「${saved.name}」。`;
  }
  describe();
  if (!current) error.textContent = '无法读取本机偏好。请检查浏览器的存储权限。';
  editor = {
    sync(scene) {
      // Keep an active preview when another tab changes the saved preference.
      feedback.textContent = `其他页面已保存「${scene.name}」。取消可采用该场景，保存可使用当前选择。`;
    },
  };
  form.addEventListener('change', () => {
    apply(sceneFor(radios.value));
    describe();
  });
  for (const button of dialog.querySelectorAll('[data-dismiss-scene]')) {
    button.addEventListener('click', () => dialog.close());
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    const scene = sceneFor(radios.value);
    try {
      localStorage.setItem(key, scene.id);
    } catch {
      error.textContent = '场景未保存。请检查浏览器存储权限或剩余空间，再试一次。';
      return;
    }
    saved = scene;
    dialog.close();
    announce(`已保存专注场景「${scene.name}」。`);
  });
  dialog.addEventListener('close', () => {
    observer.disconnect();
    editor = null;
    saved = readScene() ?? saved;
    apply(saved);
  }, { once: true });
  dialog.showModal();
  dialog.scrollTop = 0;
}
