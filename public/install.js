let promptEvent;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  promptEvent = event;
});
window.addEventListener('appinstalled', () => {
  promptEvent = null;
  document.querySelector('#install-pact')?.remove();
});

export function isStandalone() {
  return Boolean(
    navigator.standalone ||
      window.matchMedia?.('(display-mode: standalone)').matches,
  );
}

function detectPlatform() {
  const ua = navigator.userAgent || '';
  const inAppMatchers = [
    [/MicroMessenger/i, '微信'],
    [/WhatsApp/i, 'WhatsApp'],
    [/Instagram/i, 'Instagram'],
    [/Line\//i, 'LINE'],
    [/QQ\//i, 'QQ'],
    [/Weibo/i, '微博'],
    [/FBAN|FBAV/i, 'Facebook'],
    [/BytedanceWebview|TikTok|aweme/i, '抖音/TikTok'],
    [/DingTalk|Lark|Feishu/i, '办公软件'],
  ];
  let inAppName = null;
  for (const [re, label] of inAppMatchers) {
    if (re.test(ua)) {
      inAppName = label;
      break;
    }
  }
  const ios =
    /iPhone|iPad|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  return { inApp: Boolean(inAppName), inAppName, ios, android };
}

function el(root, tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  root.append(node);
  return node;
}

async function triggerNativePrompt() {
  if (!promptEvent) return false;
  const event = promptEvent;
  promptEvent = null;
  try {
    await event.prompt();
    const { outcome } = await event.userChoice;
    if (outcome === 'accepted') {
      document.querySelector('#install-pact')?.remove();
      return true;
    }
  } catch {
    // Prompt expired; fall back to manual instructions.
  }
  return false;
}

export function openInstallModal() {
  if (document.querySelector('.install-dialog[open]')) return;
  const dialog = el(document.body, 'dialog', null, 'install-dialog');
  const title = el(dialog, 'h3', '添加到手机主屏幕');
  title.id = 'install-dialog-title';
  dialog.setAttribute('aria-labelledby', title.id);

  if (isStandalone()) {
    el(dialog, 'p', '你当前已通过主屏幕图标打开「圣诞密约」，无需重复添加。');
  } else {
    const { inApp, inAppName, ios, android } = detectPlatform();
    if (inApp) {
      el(
        dialog,
        'p',
        `检测到你正在使用 ${inAppName} 内置浏览器，内置浏览器无法直接固定到主屏幕。请先转到系统浏览器：`,
      );
      const list = el(dialog, 'ol', null, 'guide-steps');
      el(list, 'li', '点击屏幕右上角「…」或「⋯」菜单按钮。');
      el(
        list,
        'li',
        ios
          ? '选择「在 Safari 中打开」（或「在默认浏览器中打开」）。'
          : '选择「在浏览器中打开」（如 Chrome / 系统浏览器）。',
      );
      el(
        list,
        'li',
        ios
          ? '打开后点底部「分享」→「添加到主屏幕」→ 开启「作为网页 App 打开」→「添加」。'
          : '打开后点右上角「⋮」→「安装应用」或「添加到主屏幕」。',
      );
    } else if (promptEvent) {
      el(dialog, 'p', '当前浏览器支持一键固定到桌面，全屏体验更流畅。');
      const installBtn = el(dialog, 'button', '一键添加到主屏幕');
      installBtn.type = 'button';
      installBtn.onclick = async () => {
        if (await triggerNativePrompt()) dialog.close();
        else {
          installBtn.remove();
          el(
            dialog,
            'p',
            '未弹出安装框时，请点击浏览器右上角「⋮」菜单，选择「安装应用」或「添加到主屏幕」。',
          );
        }
      };
    } else if (ios) {
      el(dialog, 'p', '在 iPhone / iPad 的 Safari 浏览器中按以下 3 步操作：');
      const list = el(dialog, 'ol', null, 'guide-steps');
      el(list, 'li', '点击底部工具栏的「分享」按钮（带向上箭头的方框）。');
      el(list, 'li', '向上滑动菜单，点击「添加到主屏幕」。');
      el(
        list,
        'li',
        '确认已开启「作为网页 App 打开」（如有此选项），点击右上角「添加」。',
      );
    } else if (android) {
      el(dialog, 'p', '在 Android Chrome 或系统浏览器中按以下步骤操作：');
      const list = el(dialog, 'ol', null, 'guide-steps');
      el(list, 'li', '点击浏览器右上角「⋮」菜单按钮。');
      el(list, 'li', '选择「安装应用」或「添加到主屏幕」。');
      el(list, 'li', '在弹窗中点击「安装」或「添加」即可。');
    } else {
      el(
        dialog,
        'p',
        '可在浏览器地址栏右侧或菜单中选择「安装应用 / 添加到主屏幕」。建议在手机系统浏览器中使用。',
      );
    }

    el(
      dialog,
      'p',
      '身份恢复提示：首次从主屏幕图标打开时，系统浏览器与主屏幕 App 的登录状态可能独立。只需输入原卡 6 位数字或重扫原二维码，即可「恢复我的玩家身份」，不会创建重复玩家，联盟与情报全部保留。',
      'guide-note',
    );
  }

  const closeBtn = el(dialog, 'button', '知道了', 'secondary');
  closeBtn.type = 'button';
  closeBtn.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
}

export function installGuide(root) {
  if (isStandalone()) return;
  if (localStorage.getItem('pact-install-dismissed') === '1') return;

  const { inApp, inAppName, ios } = detectPlatform();
  const banner = el(root, 'aside', null, 'install-banner');
  banner.id = 'install-pact';
  el(banner, 'strong', '添加到主屏幕');
  el(
    banner,
    'p',
    inApp
      ? `当前在 ${inAppName} 内置浏览器打开，建议先点「…」转到系统浏览器再添加到主屏幕。`
      : ios
        ? '固定到手机桌面全屏游玩，避免误关网页；随时可从顶部「规则」再次查看步骤。'
        : '添加到桌面全屏打开，切回游戏更顺手；随时可从顶部「规则」再次查看步骤。',
  );

  const row = el(banner, 'div', null, 'install-actions');
  const primary = el(
    row,
    'button',
    promptEvent && !inApp ? '一键添加' : '查看添加步骤',
  );
  primary.type = 'button';
  primary.onclick = async () => {
    if (promptEvent && !inApp) {
      if (await triggerNativePrompt()) return;
    }
    openInstallModal();
  };

  const later = el(row, 'button', '稍后', 'secondary');
  later.type = 'button';
  later.onclick = () => {
    localStorage.setItem('pact-install-dismissed', '1');
    banner.remove();
  };
}
