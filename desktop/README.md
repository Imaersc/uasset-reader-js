# UAsset Reader 桌面版

## 打开与浏览

双击 Windows x64 便携程序 **UAssetReader.exe**。用顶部的「打开文件」或拖入 **.uasset**、**.umap** 可以直接查看单个包。源文件以只读方式打开。

- **资源库 → 扫描结果**。点击「选择目录」后按用途筛选资源，或按文件名和相对路径搜索。用途根据扩展名、文件名前缀和目录推断。扫描目录默认留空，手动选择的目录用于当前会话。需要启动时扫描，可在配置里填写 **rootDirectory**。
- **资源库 → 打开历史**。从扫描结果、文件对话框或拖放打开的资源均会加入历史。历史按最近打开时间排序，保存最近 100 个不同路径。程序关闭后可再次打开。
- **包查看 → 资产摘要**。打开文件后显示资源类、文件大小和包内预览。静态网格另外显示 MinLOD、平台覆盖值、Nanite 计数、各级 LOD 和材质分段。
- **包查看 → 技术详情**。展开后可访问对象属性、名称、依赖、注册表和原始二进制。点击字段、名称、对象或属性可定位到对应字节。二进制可按区段、整文件或现有的 **.uexp**、**.ubulk** 等伴随文件浏览，支持输入带或不带 **0x** 的十六进制偏移。

### 静态网格统计

点击任一级 LOD，可查看该级 Section 的索引、材质槽和材质资源路径。顶点和三角面取自文件中每级源模型的统计缓存。资源注册表如记录了 LOD0 渲染统计，会在表下单独显示。Nanite 顶点和三角面为资产注册表中的输入几何计数。

有些自动生成的 LOD 在编辑器资产里只保存设置，所缺的源模型计数会显示「包内未记录」。不支持的序列化布局显示「暂未解析」。预览取自资源包已保存的缩略图。

「UE 版本」区分文件记录的保存版本、兼容版本、序列化编号和项目引擎版本。项目引擎来自资源目录上层找到的 **Build.version**。包内版本为空时，界面显示「文件未记录」。

对象属性视图展示已识别的属性标签及常见标量和对象引用。复杂原生类型通过原始字节查看。缺少无标签属性所需的类型映射，或遇到无法解析的区段时，界面会显示原因，并保留原始字节查看。

## 配置

通过「选项 → 编辑配置」打开 **%APPDATA%\uasset-reader-js\config.json**。首次启动会自动建立默认文件。保存修改后点击「选项 → 重新读取配置」，也可以重启程序。打开历史保存在同目录的 **history.json**。

| JSON 字段 | 用途 |
| --- | --- |
| **rootDirectory** | 启动时扫描的绝对路径。默认空字符串。 |
| **defaultAssetCategory** | 资源用途的默认筛选。默认 **all**，其他可用值为 **maps**、**materials**、**textures**、**meshes**、**animation**、**cinematics**、**effects**、**audio**、**blueprints**、**data**、**other**。 |
| **visibleDetails** | 包查看左栏显示的栏目及排列顺序。默认配置包含全部可用值。 |
| **defaultDetail** | 打开资源时默认显示的信息。默认 **overview**。 |
| **defaultDetailByAssetClass** | 按实际资源类覆盖默认信息。例如 **"Texture2D": "properties"**。 |
| **defaultBinarySection** | 默认二进制区段。例如 **summary**、**names**、**imports**、**exports**、**registry**、**file**。配置的区段缺失时，程序会选择可用区段。 |

若希望自动扫描剑网 3 的资源目录，可把 **rootDirectory** 设为 **"E:\\JX3_UE\\Product\\JX3Client\\Content\\data"**。Windows JSON 路径中的反斜杠需写成两个。

## 命令行与 MCP

便携版使用同一个 **UAssetReader.exe**。无参数启动桌面界面，`inspect`、`hex`、`scan` 执行命令行操作，`mcp` 启动本地 MCP 服务。命令示例与客户端配置见[发布版用户指南](portable/README.md)。

## 从源码构建

在 Windows x64 上安装 Go 1.23 或以上版本和仓库要求的 Node.js 后，在仓库根目录执行以下命令。

    npm ci
    npm run build
    npm ci --prefix desktop
    npm ci --prefix desktop/tools
    npm run build:exe --prefix desktop

发布文件为 **desktop/release/UAssetReader.exe** 和 **desktop/release/README.md**。exe 内置共享的 Electron 运行时，用户运行时无需安装 Node.js 或 Go。

开发时可运行 `npm start --prefix desktop` 启动桌面界面，或运行 `node desktop/tools/cli.mjs --help` 使用命令入口。
