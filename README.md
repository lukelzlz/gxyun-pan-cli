# gxyun-pan-cli

观星云云盘的命令行工具，适用于 macOS 和 Linux。

这个实现使用 Node.js 原生 `http`/`https` 请求和流式 `multipart` 上传，运行时不依赖第三方业务库；仓库里额外接入了 `pkg` 作为打包工具，用来产出 macOS 和 Linux 单文件可执行程序。

## 要求

- Node.js 20 或更高版本

## 安装与运行

```bash
npm install
chmod +x ./bin/gxyun-pan.js
./bin/gxyun-pan.js --help
```

也可以通过 `npm` 链接成全局命令：

```bash
npm link
gxyun-pan --help
```

## 打包

先安装依赖：

```bash
npm install
```

构建 macOS ARM64：

```bash
npm run build:macos
```

构建 Linux ARM64：

```bash
npm run build:linux
```

构建 Linux x86_64：

```bash
npm run build:linux-x64
```

一次构建全部目标：

```bash
npm run build
```

产物会输出到 `dist/` 目录：

- `dist/gxyun-pan-macos-arm64`
- `dist/gxyun-pan-linux-arm64`
- `dist/gxyun-pan-linux-x64`

如果网络较慢，可以在构建前挂代理：

```bash
export https_proxy=http://127.0.0.1:7890
export http_proxy=http://127.0.0.1:7890
export all_proxy=socks5://127.0.0.1:7890
npm run build
```

## 鉴权

支持三种方式，优先级从高到低：

1. 命令行参数 `--api-key`
2. 环境变量 `GXYUN_API_KEY`
3. 本地配置文件

鉴权位置也支持两种模式：

- `header`：通过 `X-API-KEY` 发送，默认值
- `query`：通过 URL 中的 `api_key` 参数发送

保存 API Key：

```bash
gxyun-pan config set-api-key YOUR_KEY
gxyun-pan config set-auth-mode header
gxyun-pan config set-auth-mode query
```

查看当前配置状态：

```bash
gxyun-pan config show
```

默认配置路径：

- macOS: `~/Library/Application Support/gxyun-pan-cli/config.json`
- Linux: `~/.config/gxyun-pan-cli/config.json`
- 若设置了 `XDG_CONFIG_HOME`，则优先使用它

也可以用环境变量：

```bash
export GXYUN_API_KEY=YOUR_KEY
export GXYUN_AUTH_MODE=header
```

## 常用命令

创建根目录：

```bash
gxyun-pan init-root
gxyun-pan init-root --folder-prefix work
```

检查是否已开通云盘：

```bash
gxyun-pan check-subscription
```

列出目录内容：

```bash
gxyun-pan ls
gxyun-pan ls 0
gxyun-pan ls 123
```

创建文件夹：

```bash
gxyun-pan mkdir docs
gxyun-pan mkdir images --parent 123
```

上传文件：

```bash
gxyun-pan upload ./demo.png
gxyun-pan upload ./demo.png --folder 123
```

大文件会自动在本地生成分卷 zip 后逐片上传，默认分片大小是 `500MB`：

```bash
gxyun-pan upload ./mc_full_backup.zip
gxyun-pan upload ./mc_full_backup.zip --split-size-mb 500
gxyun-pan upload ./my-folder --split-size-mb 500
```

运行时会输出进度信息，例如：

```text
[gxyun-pan] Preparing upload for mc_full_backup.zip (8.58 GB)
[gxyun-pan] Creating split zip for mc_full_backup.zip with 500 MB parts...
[gxyun-pan] Created 18 archive part(s): mc_full_backup.zip.z01, ...
[gxyun-pan] Starting multipart upload of 18 part(s).
[gxyun-pan] Uploading part 1/18: mc_full_backup.zip.z01
```

说明：

- 小于分片阈值的普通文件会直接上传
- 大于阈值的文件会先切成 zip 分卷再逐片上传
- 目录上传也会先打成分卷 zip
- 默认上传成功后会清理临时分卷文件

如果你想保留本地生成的分卷文件，便于断点观察或手工重传：

```bash
gxyun-pan upload ./mc_full_backup.zip --keep-parts
```

删除到回收站：

```bash
gxyun-pan delete --file 1001 --file 1002
gxyun-pan delete --folder 2001
```

查看回收站：

```bash
gxyun-pan trash
```

恢复文件或目录：

```bash
gxyun-pan recover --file 1001
gxyun-pan recover --folder 2001
```

彻底删除：

```bash
gxyun-pan purge --file 1001
gxyun-pan purge --folder 2001
```

创建分享链接：

```bash
gxyun-pan share 1001
gxyun-pan share 1001 --password 1234 --expire-days 7
```

调用任意 action：

```bash
gxyun-pan raw getFileList --data '{"folder_id":0}'
gxyun-pan raw checkSubscription
```

## 输出

命令的最终结果统一输出格式化 JSON，便于：

- 直接阅读
- 用 `jq` 进一步处理
- 后续接 shell 脚本

对于耗时较长的上传任务，运行过程中的状态日志会输出到 `stderr`，不会污染最终的 JSON 结果。

示例：

```bash
gxyun-pan ls 0 | jq '.data.fileList'
```

## 测试

```bash
npm test
```

## 后续可加

- `download` 命令
- 表格化输出模式
- Shell completion
- 上传重试与断点续传
