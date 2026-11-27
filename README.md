# Hcut — 零闪烁截屏贴图 × 离线 PP-OCRv6 识屏与选中即搜工作台

**Hcut** 是一款专为 Windows 10 / 11（原生支持 **x86_64** 与 **ARM64** 双架构）打造的轻量桌面生产力工具，融合了 **Snipaste 级物理像素零闪烁截屏 / 原位悬浮贴图** 与 **离线 PP-OCRv6 屏幕识字 / 原图旋转划词即搜 / 拖图搜图**。

---

## 核心特性

- **双屏混合高分屏零闪烁、零漂移截屏 (`F1`)**
  - 常驻内存映射 `CreateDIBSection` 抓屏（`~7ms`）+ 纯单画布 GPU 原子渲染放大镜与 `1px` 极细选区框，消除多屏混合缩放（如 `150%` + `187.5%`）下的边缘跳变与全屏 MPO 闪黑；
  - 三级智能窗口探测（DWM 顶层窗口 + `EnumChildWindows` 子控件 + MSAA 无障碍元素穿透命中），支持滚轮 / `Tab` 切换父子层级、`W/A/S/D` 逐物理像素移准星、方向键 / `Ctrl+方向键` 逐物理像素微调选区；
  - 内置完整标注工具栏（矩形/椭圆、单多边形渐粗实心/空心/燕尾箭头、画笔、记号笔、像素马赛克/高斯模糊、递增序号、描边文字、橡皮擦、20 色调色盘 + HSV 自定义取色器）。
- **像素级原位悬浮贴图 (`F3` / `Shift+F3`) + 贴图直接划词**
  - 原位贴图与桌面原像素 `0.00px` 严丝合缝对齐，Win32 `SWP_NOSIZE` 跨屏拖拽零畸变；
  - 支持贴图表面一键开启离线 `PP-OCRv6` 旋转拟合透明字层（`O`），直接在悬浮贴图上划选文字即可搜索、翻译或复制。
- **100% 离线 PP-OCRv6 识屏与多标签搜索工作台 (`Alt+O` / `Alt+S`)**
  - 内置 `PP-OCRv6` ONNX 离线检测与识别模型，无需联网、零隐私泄露，预热后单次识别约 `180ms`；
  - 左右分栏 Apple macOS Sequoia / Liquid Glass 视觉风格（支持 **浅色 / 深色 / 跟随系统**），原图与编辑框双向联动高亮；
  - 支持直接将左侧截图原图拖入右侧 Google Lens / Yandex / 必应视觉 / 百度识图完成以图搜图。

---

## 下载安装（支持 x86 与 ARM 双架构）

前往 **[Releases](https://github.com/todaroroad/Hcut/releases)** 下载对应处理器架构的 `.exe`：

| 处理器架构 | 安装版（支持自定义目录与快捷方式） | 单文件便携版（双击即用，免安装） |
| :--- | :--- | :--- |
| **x86 架构 (`x64` / Intel & AMD 64位)** | `Hcut-1.0.0-x64-Setup.exe` | `Hcut-1.0.0-x64-Portable.exe` |
| **ARM 架构 (`arm64` / Windows on ARM 原生)** | `Hcut-1.0.0-arm64-Setup.exe` | `Hcut-1.0.0-arm64-Portable.exe` |

---

## 默认快捷键（可在偏好设置中自定义）

| 功能 | 默认快捷键 | 冲突自动备用键 |
| :--- | :--- | :--- |
| **截屏 (Snip)** | `F1` | `Alt+A` |
| **贴图 (Paste / Pin)** | `F3` | `Alt+X` |
| **隐藏 / 显示所有贴图** | `Shift+F3` | `Alt+Shift+X` |
| **框选直接识屏** | `Alt+O` | `Alt+Shift+O` |
| **全局选中即搜** | `Alt+S` | `Alt+Shift+S` |

---

## 云端自动打包与发版（GitHub Actions）

无需在本地配置打包环境或下载双架构依赖，仓库已内置 **[Cloud Build & Release Hcut (x64 & ARM64)](.github/workflows/release.yml)** 云端并发构建流水线：

1. **网页端一键触发（`workflow_dispatch`）**
   - 打开仓库顶部 **Actions → Cloud Build & Release Hcut (x64 & ARM64) → Run workflow**；
   - **仅云端打包验证**：`release_tag` 留空直接运行，云端将并发编译生成 `Hcut-win-x64` 与 `Hcut-win-arm64` 四个 `.exe` 供直接下载；
   - **云端打包并直接发版**：在 `release_tag` 填入版本号（如 `v1.0.1`），云端编译完成后会自动计算 `SHA256SUMS.txt` 并创建/更新对应的 GitHub Release。
2. **推送标签自动发版（`git tag`）**
   ```powershell
   git tag v1.0.1
   git push origin main --tags
   ```
   推送任何 `v*` 标签后，GitHub 云端将自动并发完成 `x64` 与 `arm64` 的 `Setup.exe` + `Portable.exe` 打包并发布到 Releases。

---

## 本地开发与构建

```powershell
# 1. 安装依赖
npm install

# 2. 启动开发环境
npm start

# 3. 本地构建 x86_64 或 ARM64 安装版 + 便携版 .exe（产物位于 release/）
npm run dist:x64
npm run dist:arm64
```

## License

MIT
