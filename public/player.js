import { code } from './codes.js';
import { request } from './supabase.js';

const entryToken = window.location.hash.slice(1);
const score = document.querySelector('#score');
const message = document.querySelector('#message');
const title = document.querySelector('#event-title');
const playerNumber = document.querySelector('#player-number');
const points = document.querySelector('#points');
const formatPoints = new Intl.NumberFormat('zh-Hans', { maximumFractionDigits: 2 });

async function refreshScore() {
  try {
    const player = await request('/rest/v1/rpc/pact_player_score', { entry_token: entryToken });
    if (!player) {
      score.hidden = true;
      title.textContent = '';
      message.textContent = '此玩家链接暂不可用，请联系主持人。';
      return;
    }
    title.textContent = player.title;
    playerNumber.textContent = `玩家 ${code(player.number)}`;
    const formatted = formatPoints.format(player.points);
    if (points.textContent !== formatted) points.textContent = formatted;
    score.hidden = false;
    message.textContent = '';
  } catch {
    message.textContent = '暂时无法更新积分，正在重试。';
  } finally {
    setTimeout(refreshScore, 5000);
  }
}

if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(entryToken)) {
  refreshScore();
} else {
  message.textContent = '请打开主持人发给你的个人积分链接。';
}
