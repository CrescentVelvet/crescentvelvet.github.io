# 三体运动页回归脚本

`_pages/three_body.html` 的零依赖 CDP 回归（Edge headless）。

## 用法

```bash
# 源文件回归（124 项断言）
node tools/threebody/e2e.js

# Jekyll 构建产物回归（12 项断言，会自动先构建）
node tools/threebody/e2e_site.js
```

托管 Node：`C:/Users/wangyufeng/.workbuddy/binaries/node/versions/<先 ls>/node.exe`

Ruby 路径默认 `D:/Ruby34-x64/bin/ruby.exe`，可用环境变量 `RUBY` 覆盖。

## 产物位置

截图、Edge profile、Jekyll 构建产物一律落回 `.workbuddy/tmp/`（已被 gitignore，不污染仓库）：

- `e2e.js` → `.workbuddy/tmp/threebody_e2e/`
- `e2e_site.js` → `.workbuddy/tmp/threebody_site/`

## 覆盖范围

| 段 | 内容 |
|---|---|
| A | 物理回归（对照已验证实测值：fig8 漂移 5.9e-9 / lagrange 1.2e-14 / pyth ε²=0.01） |
| B | 星球半径 ∝ m^(1/3)、随取景比例尺缩放、最小间距封顶 |
| B2 | 层级三体专项（质心/动量/圆轨道/层级结构保持/微扰禁用原因） |
| C | 确定性（同参数两次加载 pos 逐位一致） |
| D | 视角拖拽（真实 `Input.dispatchMouseEvent`）、滚轮缩放、复位 |
| E–F | 预设切换、质量滑块（重置 E0 + 标"已偏离预设"） |
| G–H | 矢量显示、微扰对照三档（含置灰原因） |
| I | 飞散边界（透视分母钳制回归） |
| J | 读数/说明面板（含尺度说明、教学边界） |
| K | 窄屏（抽屉、命中测试 `(200,300)` 必须命中画布） |
| N | 重置模拟（飞散后重置、Backspace、预设切换停 t=0） |
| M | 错误收集（`Runtime.exceptionThrown` + `Log.entryAdded` + `Runtime.consoleAPICalled`） |

## 注意

- 断言一律用**实测对照值**，不写"某数非零"这种假断言。
- 必须对 Jekyll 构建产物也跑一遍 —— 源文件通过 ≠ 线上可用（`layout: null` 页的 front matter 剥离、潜在压缩都只有构建后才体现）。
- favicon 404 按白名单处理。
