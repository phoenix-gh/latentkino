# 本地字幕单词对齐工具

Whisper.cpp v1.8.2，Windows x64 CPU 版，MIT 许可（见 LICENSE）。本地字幕通过 DTW 单词对齐核对句首句尾，再采用覆盖对应单词的人声边界，兼顾完全漏检与仅命中部分音节的情况；复用用户已有的 Whisper 模型，不上传音频。

- 官方源码：https://github.com/ggml-org/whisper.cpp/tree/v1.8.2
- 官方发行文件：https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip
- 发行 ZIP 的 SHA256：`b1514ebc099765e39fa37eb780b92a140a94c86bb0b3b3d98226b38825979732`
- 从 ZIP 的 `Release` 目录提取 `whisper-cli.exe`、`whisper.dll`、`ggml.dll`、`ggml-base.dll`、`ggml-cpu.dll`。无需 CUDA 或 SDL。
- 整个目录随现有 `resources/speech` 规则分发，不依赖开发机器的 PATH。

EXE 和 DLL 是本机准备的运行依赖，由 `.gitignore` 排除，不提交到 Git。仓库仅保存本说明、许可证及固定版本的 `manifest.json`。

首次开发或打包前，下载上述官方 ZIP，核对 `manifest.json` 中的 `archiveSha256` 后解压，运行 `node scripts/prepare-whisper-tools.cjs "解压目录/Release"`。脚本逐个校验文件 SHA-256，再复制到本目录；不传目录时仅校验本地已有工具。发布包仍须包含这些文件，`.gitignore` 不影响资源打包。

对齐必须同时指定 `-dtw <模型类型>` 与 `-nfa`；默认 Flash Attention 会禁用 DTW 并输出 `t_dtw=-1`。`t_dtw` 以 10 毫秒为单位，普通 `offsets` 仍可能将片头环境声计入台词，不能代替 DTW。当前支持从 GGML 文件头确定的 tiny/base/small/medium（英文与多语言）；无法确定的模型继续使用现有人声检测。

升级时重新校验发行文件哈希、许可与所需 DLL，运行字幕对齐单元测试，并用含片头环境声的原声检查完整与裁剪片段的时间。
