# FLEETING WORLD · 粒子服装展示页

**Created by ASAGIRI** · [Live digital couture archive](https://rwayana.shop/)

项目定位为桌面展示页，本轮不新增或验收手机布局。原有响应式规则保留。

FLEETING WORLD 是一套无需前端构建的静态网站。浏览器使用原生 WebGPU / WGSL 渲染体素背景及服装粒子转场，标题使用 Canvas 2D 动画。它不依赖 Three.js，也不播放旧版走台视频。

商品目录由 `showroom-catalog.json` 管理。「四季」包含春、夏、秋、冬，「自然之息」包含花息、紫霭、青栖、浮光。右侧先选系列，再选款式。每款按正面、背面、工艺展板的顺序浏览，左右箭头、方向键、滚轮和横向拖动可切换场景。

## 本地预览

在本目录运行：

```sh
python3 -m http.server 4192 --bind 127.0.0.1
```

打开 <http://127.0.0.1:4192/>。WebGPU 需要安全上下文，本地使用 localhost/127.0.0.1，部署使用 HTTPS；不要直接双击 HTML。4191 是用户排除的端口。若 4192 已占用，先确认是否为本项目的已有服务；不要停止未知服务，可用其他空闲端口临时检查。

页面无需 npm 安装或打包。Python 图片工具的依赖与页面运行相互独立。

## 文件与职责

| 文件 | 用途 |
| --- | --- |
| `index.html` | 页面入口、标题、选款栏、说明与切换按钮 |
| `styles.css` | 背景、排版、响应式布局及减少动态效果样式 |
| `voxel-backdrop.js` | WebGPU 初始化、背景网格和服装转场 |
| `showroom-gallery.js` | 目录校验、共用导航、输入和静态回退 |
| `step-assets.js` | 有上限的 GPU 素材缓存及加载调度 |
| `particle-worker.js` | 后台线程解码图片、采样与生成粒子 |
| `voxel-backdrop.wgsl` | 体素背景计算与绘制 |
| `morph-stage.wgsl` | 服装粒子变形与照片过渡 |
| `masthead-voxels.js` | 标题粒子揭示与指针交互 |
| `showroom-catalog.json` | 服装名称、配色及各视图资源 |
| `assets/showroom/` | 透明正背面图及工艺展板 |
| `tools/add-look.py` | 抠图、对齐、生成展板及登记服装 |

无 WebGPU、初始化失败或设备丢失时使用静态图片画廊。图片加载失败会保留当前画面并提供重试。目录读取或格式出错时显示重试提示。开场中操作会跳过开场；连续选择以最后目标为准；系统启用减少动态效果时直接完成切换。

粒子采样在 Worker 中执行。桌面使用 26 万粒子、最多缓存 4 个场景；粗指针设备使用 13 万粒子、最多缓存 3 个场景，并降低背景和像素预算。仅预载相邻视图，过时请求会取消，淘汰资源会销毁。上传新资源时可能短暂多占一个场景的资源；预算不代表实际设备显存总用量。

## 素材与目录

目录的 `series` 声明系列 ID 和英文显示名 `en`。服装的 `series` 引用系列 ID，每款还包含唯一 `id`、英文名 `en`、中文档案名 `zh`、主色 `accent`、色卡 `swatches`、三组粒子颜色 `tints` 和非空 `steps`。展厅显示英文名，可用 `railLabel` 指定选款栏的英文简称，用 `subtitle` 补充英文款式说明。视图包含 `id`、图片 `url`、世界高度 `worldH` 与垂直偏移 `offsetY`。图片路径相对于站点根目录。

正面和背面应使用透明背景、完整全身、相近机位与比例的图片。工艺展板使用透明底图，将面料与细节放在独立版面中。切换保持人物尺寸和头脚位置连贯。春、夏、秋款已分别依据 Spring Wind、Mist After Rain 和 Fading Meadow 原始展板重建为 v2 PNG。

两组系列的在用正背面为统一模特的透明底 AI 试穿图。四季上身图以各款工艺展板的独立裙型为参考。「自然之息」的四张展板由对应款式的原始正背面单品图排版而成。

## 新增或替换服装

安装工具依赖：

```sh
uv sync --locked
```

用已有服装的 `id` 可替换同款并沿用系列。新 `id` 需用 `--series` 选择 `four-seasons` 或 `breath-of-nature`。

```sh
uv run --locked python tools/add-look.py --id spring-wind --en "Spring Wind" --zh "春 · 春风拂芦水彩长裙" --front /绝对路径/front.png --back /绝对路径/back.png --swatches "#E8E0D5,#AFB39C,#B6BDC3,#E0CDA3" --tints "#7E8D74,#A9B5B8,#E8E0D5"
```

更新已有服装时，默认保留现有工艺展板。`--keep-board` 明确保留；`--rebuild-board` 明确重新生成；`--board /路径/board.png` 直接提供完成的展板。三者互斥。

`--piece`、`--macro`、`--craft` 可提供独立单品、面料特写和工艺细节图，提供这些参数表示重新生成展板。新服装未提供细节时按正背面图自动裁切。工具以 `sp-model.webp` 为对齐基准。已有透明图片无需系统抠图；不透明图片的抠图依赖 macOS Vision 和 Swift 开发工具。

工具先校验 ID、配色、输入图和现有目录，在临时目录生成整套素材，再替换文件并最后更新目录；普通写入异常会回滚已替换文件。导入锁阻止并发写入。多文件替换不保证断电或强制终止时的原子性，重要原图仍应另存。

## 自动检查

```sh
node --test tests/step-assets.test.mjs
uv run --locked python -m unittest discover -s tests -v
```

缓存测试覆盖校验、失败重试、淘汰释放和取消过时请求。导入测试仅使用临时目录，覆盖配色校验、透明度、保留展板和写入失败回滚，不改动现有商品素材。

## 验证重点

- 正常进入与开场未结束时操作；正反切换、跨系列、首尾环回。
- 连续快速操作、慢图片和图片失败重试，以最后一次选择为准。
- WebGPU 不可用、初始化失败及设备丢失时，静态画廊仍可浏览。
- 系统减少动态效果：首次进入及运行中切换偏好，画面与导航保持完整。
- 桌面键盘焦点、按钮名称和底部文字可读性。手机布局不在当前开发与验收范围。
- 检查浏览器错误、资源缓存上限及后台暂停，改动完成后集中验证。

## 与历史项目的区别

早期版本使用过 Three.js 人台和视频系列构建器。当前展厅通过 `index.html` 启动。
