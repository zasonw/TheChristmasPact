let promptEvent;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  promptEvent = event;
});
window.addEventListener('appinstalled', () => {
  promptEvent = null;
  document.querySelector('#install-pact')?.remove();
});

export function installGuide(root) {
  if (navigator.standalone || matchMedia('(display-mode: standalone)').matches) return;

  const details = document.createElement('details');
  details.id = 'install-pact';
  const summary = document.createElement('summary');
  summary.textContent = '添加到主屏幕';
  details.append(summary);
  const notice = document.createElement('p');
  notice.textContent = '下次从主屏幕直接打开游戏。换设备时请使用原入场卡恢复身份。';
  const add = document.createElement('button');
  add.textContent = '添加';
  const later = document.createElement('button');
  later.className = 'secondary';
  later.textContent = '稍后';
  const instructions = document.createElement('p');
  instructions.hidden = true;
  add.onclick = async () => {
    if (promptEvent) {
      const event = promptEvent;
      promptEvent = null;
      try {
        await event.prompt();
        if ((await event.userChoice).outcome === 'accepted') details.remove();
        return;
      } catch {
        // Fall through to the browser instructions if the prompt expired.
      }
    }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    instructions.textContent = ios
      ? '在 Safari 点「分享」→「添加到主屏幕」。若看到「作为网页 App 打开」，请开启后点「添加」。'
      : '在浏览器菜单选择「安装应用」或「添加到主屏幕」。如果当前浏览器没有此选项，请用系统浏览器打开游戏首页。';
    instructions.hidden = false;
  };
  later.onclick = () => {
    localStorage.setItem('pact-install-dismissed', '1');
    details.open = false;
  };
  details.open = localStorage.getItem('pact-install-dismissed') !== '1';
  details.append(notice, add, later, instructions);
  root.append(details);
}
