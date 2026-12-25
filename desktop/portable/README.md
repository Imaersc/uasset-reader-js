# UAsset Reader

UAsset Reader 是 Windows x64 便携工具，用于只读查看 Unreal Engine 的 **.uasset** 和 **.umap** 文件。桌面界面、命令行和 MCP 共用同一套解析器。

## 快速开始

下载 **UAssetReader.exe** 后双击启动，无需安装。首次启动会将内置运行文件解包到本机缓存，后续启动会复用缓存。

- 用「打开文件」或拖放查看单个资源。在「资源库 → 扫描结果」选择目录，可按用途、文件名和相对路径筛选。
- 「资产摘要」显示资源类型、文件大小、UE 版本和包内缩略图。静态网格还可查看 MinLOD、Nanite 计数、各级 LOD 和材质分段。
- 「技术详情」可查看对象属性、名称、依赖和注册表，并按区段或偏移浏览原始字节。同目录下识别到的 `.uexp`、`.ubulk` 等伴随文件也可查看。

「包内未记录」和「暂未解析」是两种不同的状态。对于复杂或缺少类型信息的属性，可继续在二进制视图中查看原始字节。

## 命令行

在 exe 所在目录打开 PowerShell，运行下列命令。把示例路径换成你的资源路径。

```powershell
.\UAssetReader.exe --help
.\UAssetReader.exe inspect "D:\Project\Content\SM_Chair.uasset"
.\UAssetReader.exe inspect "D:\Project\Content\SM_Chair.uasset" --section properties --index 0
.\UAssetReader.exe hex "D:\Project\Content\SM_Chair.uasset" --offset 0x100 --length 64
.\UAssetReader.exe scan "D:\Project\Content" --category meshes --query chair
```

命令结果为 UTF-8 JSON。错误写入标准错误流，失败时返回非零退出码。`--page` 和 `--index` 从 0 开始。`inspect` 可用 `--include-image` 附带包内缩略图。`hex` 的 `--source` 使用 `inspect` 结果中 `files` 的键，例如 `file`、`uexp` 或 `ubulk`。

## MCP

在 MCP 客户端中配置本地标准输入输出服务。把下面的 `command` 换成 exe 的绝对路径。

```json
{
  "mcpServers": {
    "uasset-reader": {
      "command": "C:\\Tools\\UAssetReader.exe",
      "args": ["mcp"]
    }
  }
}
```

客户端连接后可调用 `inspect_asset` 查看摘要或详情，`read_asset_hex` 读取字节，`scan_assets` 扫描和筛选目录。调用时请传资源文件或目录的绝对路径。

## 设置与本地数据

- 通过「选项 → 编辑配置」打开 `%APPDATA%\uasset-reader-js\config.json`。例如可在 `rootDirectory` 设置启动时扫描的绝对路径。保存后点击「重新读取配置」。
- 打开历史保存在同一目录中的 `history.json`。内置运行时缓存位于 `%LOCALAPPDATA%\uasset-reader-js\runtime`。
