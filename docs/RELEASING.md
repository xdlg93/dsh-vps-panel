# 发版流程

`docs/` 同时是仓库的文档目录和 GitHub Pages 站点根目录，DSH 的「插件 → 发现」从这里读索引。

- `docs/index.json`：format 1 的插件市场索引，由 `scripts/publish-market-index.mjs` 生成，**不要手改**。
- `docs/pkg/dsh-vps-panel-<版本>.tgz`：每个版本的安装包，给访问不了 github.com 的用户直链安装。
- `docs/icons/dsh-vps-panel.svg`：索引条目引用的图标。
- `docs/releases/<tag>.md`：GitHub Release 的正文，由 `release.yml` 读取。
- `docs/index.html`：给人看的落地页。
- `docs/.nojekyll`：让 Pages 跳过 Jekyll，避免文件名被改写。

索引地址：<https://xdlg93.github.io/dsh-vps-panel/index.json>

## 标准流程

```sh
# 1. 改代码，更新 CHANGELOG.md 与 package.json 的 version
# 2. 跑测试
node --test test/*.test.js
node test/client-check.mjs

# 3. 打包（保留旧版本的 tgz，只新增本版）
node scripts/pack-release.mjs

# 4. 写 Release 正文
#    新建 docs/releases/vX.Y.Z.md

# 5. 提交
git add <files>
git commit -m "release: X.Y.Z ..."

# 6. 打 tag（注释 tag，正文用第 4 步的文件）
git tag -a vX.Y.Z -F docs/releases/vX.Y.Z.md

# 7. 先推代码，再单独推 tag
git push origin main
git push origin vX.Y.Z

# 8. 生成市场索引，固定到刚推的 commit
node scripts/publish-market-index.mjs --commit "$(git rev-parse vX.Y.Z)"

# 9. 校验索引里的 tgz 与 sha256 一致
node scripts/verify-index-digests.mjs

# 10. 提交并推送索引
git add docs/index.json
git commit -m "chore: publish X.Y.Z in the plugin market index"
git push origin main
```

## 顺序上的硬约束

### 一、tag 之前，工作流必须已在默认分支上

GitHub 只在 tag 指向的 commit 里的工作流文件已存在于默认分支时才触发 tag 推送。
首次发版先推 `main`（包含 `.github/workflows/release.yml` 与 `docs/pkg` 安装包），
等待 Actions 可用后再单独推 tag。

### 二、tgz 必须在打 tag 之前提交

`release.yml` 从 tag 指向的提交里读取 `docs/pkg/dsh-vps-panel-<版本>.tgz` 上传到 Release。
先打包并提交 tgz、再打 tag，Release 的 assets 才会包含安装包。

## 分支名

仓库默认分支是 `main`。`ci.yml` 和 `release.yml` 同时监听 `master` 与 `main`。

## Release 由 Actions 发布

本地没有 GitHub token，Release 由 `release.yml` 用 runner 自带的 `GITHUB_TOKEN`
（`contents: write`）发布：

- 推送 `v*` tag → 发布该 tag 的 Release
- 改动 `docs/releases/**` → 刷新其中列出的所有 Release 正文
- Actions 页面手动 **Run workflow** → 填已有 tag 重跑；留空则刷新全部

正文取 `docs/releases/<tag>.md`，不存在时用 GitHub 自动生成的变更说明。
附件自动上传 `docs/pkg/<tag 对应的 tgz>`，并删掉名称不匹配的其他附件。

## GitHub Pages

仓库 → Settings → Pages → Source: Deploy from a branch → Branch `main` → Folder `/docs` → Save。
索引地址：<https://xdlg93.github.io/dsh-vps-panel/index.json>。

## 安装渠道

```sh
# git 通道
dsh plugin --profile web install git+https://github.com/xdlg93/dsh-vps-panel.git#vX.Y.Z

# tarball 通道
dsh plugin --profile web add https://xdlg93.github.io/dsh-vps-panel/pkg/dsh-vps-panel-X.Y.Z.tgz
```

`tgzSha256` 是 tarball 通道唯一的完整性校验，发版前必须运行 `scripts/verify-index-digests.mjs`。
