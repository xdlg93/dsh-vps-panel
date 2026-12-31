// 写 docs/index.json —— 通过 GitHub Pages 发布的 format 1 插件市场索引。
//
// 发版流程：提交并推送代码 → 用该 commit 运行本脚本 → 提交索引本身。
//
//   node scripts/publish-market-index.mjs [--commit <sha>] [--dry-run]
//
// 不给 --commit 时用 HEAD。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { compareSemverDesc } from './semver.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const commitFlag = args.indexOf('--commit');
const requestedCommit = commitFlag === -1 ? undefined : args[commitFlag + 1];

const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const commit = requestedCommit
  ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40}$/u.test(commit)) {
  throw new Error(`--commit 必须是完整的 40 位 commit SHA，收到 ${commit}`);
}
const publishTimestamp = Math.floor(Date.now() / 1000);
const indexPath = resolve(root, 'docs/index.json');

let existing;
try {
  existing = JSON.parse(await readFile(indexPath, 'utf8'));
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

const versions = [...(existing?.plugins?.[0]?.versions ?? [])]
  .filter((entry) => entry.version !== manifest.version);

const tarballPath = join(root, 'docs', 'pkg', `dsh-vps-panel-${manifest.version}.tgz`);
let tarballDigest = null;
try {
  tarballDigest = createHash('sha256').update(await readFile(tarballPath)).digest('hex');
} catch {
  // 没有打包也能发，只是少了 tgz 兜底通道。
}

versions.push({
  version: manifest.version,
  publishTimestamp,
  source: {
    type: 'git',
    url: 'https://github.com/xdlg93/dsh-vps-panel',
    commit,
  },
  engines: { dsh: manifest.engines.dsh },
  // format 1 之外的可选字段：市场会丢弃，但 tgz 直链是网络受限用户的兜底通道，
  // sha256 是 tarball 安装唯一的完整性校验。
  tgz: `https://xdlg93.github.io/dsh-vps-panel/pkg/dsh-vps-panel-${manifest.version}.tgz`,
  ...(tarballDigest === null ? {} : { tgzSha256: tarballDigest }),
});
// 市场要求版本按 SemVer 降序。
// 不能直接比字符串："0.1.10" < "0.1.9"，十位数一出现顺序就错，
// 把 0.1.10 排在 0.1.9 后面，客户端按第一条取最新版就会装到旧版本。
versions.sort((left, right) => compareSemverDesc(left.version, right.version));

const index = {
  format: 1,
  title: {
    en: 'DSH VPS panel',
    zh: 'DSH VPS 面板',
  },
  description: {
    en: 'Manage VPN users, quotas, links and events on multiple VPS hosts through vpn-agent.',
    zh: '通过 vpn-agent 管理多台 VPS 上的 VPN 用户、配额、连接链接和事件。',
  },
  metadata: {
    keywords: ['dsh', 'dsh-plugin', 'vps', 'vpn', 'xray', 'vless', 'hysteria2', 'quota'],
  },
  plugins: [
    {
      name: manifest.name,
      title: {
        en: 'VPS panel',
        zh: 'VPS 面板',
      },
      description: {
        en: 'Manages multiple VPS hosts from DSH: host switcher and overview, SSH key setup, '
          + 'vnstat outbound traffic quota, per-user quota progress, VLESS, Hysteria2 and AnyTLS links, '
          + 'events, and quota notifications through DSH-IM.',
        zh: '在 DSH 中管理多台 VPS 主机：主机切换与总览、SSH 密钥配置、vnstat 出站流量配额、'
          + '用户配额进度、VLESS/Hysteria2/AnyTLS 链接、事件记录，以及通过 DSH-IM 推送配额通知。',
      },
      icon: 'icons/dsh-vps-panel.svg',
      author: 'xdlg93',
      homepage: 'https://github.com/xdlg93/dsh-vps-panel#readme',
      repository: {
        url: 'https://github.com/xdlg93/dsh-vps-panel',
      },
      metadata: {
        keywords: [
          'deepseek-harness',
          'dsh',
          'dsh-plugin',
          'vps',
          'vpn',
          'xray',
          'vless',
          'hysteria2',
          'anytls',
          'quota',
          'ssh',
          'multi-host',
        ],
      },
      versions,
    },
  ],
};

if (dryRun) {
  console.log(JSON.stringify(index, null, 2));
} else {
  await writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  console.log(`Wrote docs/index.json with ${versions.length} version(s), pinned to ${commit.slice(0, 8)}`);
}
