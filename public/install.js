let promptEvent;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  promptEvent = event;
});
export function addInstallHelp(root) {
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone)
    return;
  const details = document.createElement('details');
  const toggle = document.createElement('summary');
  toggle.textContent = '添加到主屏幕';
  const instructions = document.createElement('p');
  instructions.textContent =
    'Safari：点分享 → 添加到主屏幕。Chrome：打开浏览器菜单 → 安装应用或添加到主屏幕。若打开后需要恢复身份，请使用原玩家卡。';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = '安装应用';
  button.hidden = !promptEvent;
  button.onclick = async () => {
    const pending = promptEvent;
    promptEvent = null;
    button.hidden = true;
    if (pending) await pending.prompt().catch(() => {});
  };
  details.append(toggle, instructions, button);
  root.append(details);
}
