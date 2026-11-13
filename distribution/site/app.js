const platform = document.querySelector('#platform');
const downloads = document.querySelector('#downloads');
const error = document.querySelector('#load-error');
const retry = document.querySelector('#retry');
let catalog;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function validateCatalog(value) {
  if (!value || !Array.isArray(value.artifacts) || (value.version !== null && !/^\d+\.\d+\.\d+$/u.test(value.version)) || typeof value.notes !== 'string') throw new Error('服务器返回了无效的版本清单。');
  const seen = new Set();
  for (const item of value.artifacts) {
    if (!item || typeof item.url !== 'string') throw new Error('安装包地址缺失。');
    const url = new URL(item.url, location.href);
    const expectedName = `Stella Pi Workbench-${value.version}-${item.platform}-${item.arch}.${item.format}`;
    const expectedUrl = new URL(`releases/${value.version}/${item.platform}/${item.arch}/${encodeURIComponent(expectedName)}`, new URL('.', location.href));
    if (url.href !== expectedUrl.href || seen.has(item.name) || item.name !== expectedName
      || !/^[a-f0-9]{64}$/iu.test(item.sha256) || !Number.isSafeInteger(item.size) || item.size <= 0
      || !['win','mac'].includes(item.platform) || !['x64','arm64'].includes(item.arch) || !['exe','dmg','zip'].includes(item.format)
      || (item.platform === 'win' ? item.format !== 'exe' : item.format === 'exe')
      || item.version !== value.version) throw new Error('安装包信息校验失败，未显示下载按钮。');
    seen.add(item.name);
  }
  return value;
}

function render() {
  if (!catalog) return;
  downloads.replaceChildren();
  const items = catalog.artifacts.filter(item => `${item.platform}/${item.arch}` === platform.value).sort((a,b) => a.format.localeCompare(b.format));
  if (!items.length) { downloads.append(element('p', '这个平台暂未发布安装包。请确认电脑类型，或稍后再查看。', 'empty')); return; }
  for (const [index, item] of items.entries()) {
    const card = element('article', undefined, 'artifact');
    const link = element('a', `${item.format === 'zip' ? '下载更新用 ZIP' : '下载安装包'} · ${item.format.toUpperCase()}  ↓`, `download-link ${index ? 'secondary-link' : ''}`);
    link.href = item.url; link.download = item.name;
    const meta = element('p', `${(item.size/1_048_576).toFixed(1)} MB · v${item.version}`, 'artifact-meta');
    const details = element('details'); details.append(element('summary', '查看 SHA-256 校验值'), element('code', item.sha256));
    const copy = element('button', '复制校验值', 'secondary'); copy.type = 'button';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(item.sha256); copy.textContent = '已复制'; }
      catch { copy.textContent = '无法复制，请选中上方校验值手动复制'; }
    });
    details.append(copy); card.append(link, meta, details); downloads.append(card);
  }
}

async function load() {
  retry.hidden = true; error.hidden = true;
  downloads.replaceChildren(element('p', '正在获取已发布的安装包…'));
  try {
    const response = await fetch('downloads.json', { cache: 'no-store', credentials: 'omit' });
    if (!response.ok) throw new Error(`版本清单读取失败（HTTP ${response.status}）。`);
    catalog = validateCatalog(await response.json());
    document.querySelector('#version').textContent = catalog.version ? `v${catalog.version}` : '尚未发布';
    document.querySelector('#notes').textContent = catalog.notes || '此版本尚未提供更新说明。';
    render();
  } catch (cause) {
    catalog = undefined; downloads.replaceChildren();
    document.querySelector('#version').textContent = '暂不可用';
    document.querySelector('#notes').textContent = '未能读取发布信息。';
    error.textContent = cause instanceof Error ? cause.message : String(cause); error.hidden = false; retry.hidden = false;
  }
}
platform.addEventListener('change', render); retry.addEventListener('click', load);
void load();
