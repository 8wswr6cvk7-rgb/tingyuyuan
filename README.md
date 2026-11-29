# 听雨园 · 核显畅享适配版（Tingyuyuan Portable & iGPU Edition）

> **致敬与原作声明（Upstream Attribution）**  
> 本项目是基于 **[Wode44398/tingyuyuan](https://github.com/Wode44398/tingyuyuan)**（原作者：**[@Wode44398](https://github.com/Wode44398)**，MIT 开源协议）的轻量化与核显适配派生版本。  
> 原作最令人惊叹之处在于「**仅凭单个 HTML 文件、零外部图片/模型/音频资产、全程纯代码实时生成整座细雨江南文人园林**」。如果你的设备配备中高端独立显卡，强烈推荐优先体验原版：
> - 原版仓库：<https://github.com/Wode44398/tingyuyuan>
> - 原版在线体验：<https://wode44398.github.io/tingyuyuan/>
>
> 本 Fork 的目的非常简单：让没有旗舰独显的**轻薄本、核显设备与老旧电脑**，也能以高还原画质顺畅推开园门、雨中漫步。

---

## 一、实机画面预览（AMD Radeon 860M 核显 ·「流畅」档）

| 白日细雨 · 园林俯瞰 | 暮夜点灯 · 池面倒影与灯笼辉光 |
| :---: | :---: |
| ![白日细雨](docs/screenshots/shot_med_day.png) | ![暮夜点灯](docs/screenshots/shot_med_night.png) |

| 听雨堂室内 · 约 35 FPS 漫步 | 极速档 (`low`) · 入门核显兼容 |
| :---: | :---: |
| ![听雨堂室内](docs/screenshots/shot_med_hall.png) | ![极速档](docs/screenshots/shot_low_day.png) |

---

## 二、快速下载与启动（Windows 免安装）

1. 下载成品压缩包 **`听雨园.zip`**（约 420 MB，包含预烘焙高还原资产与免安装启动器）：
   - **GitHub Releases（推荐直连）**：[前往 Releases 下载最新版 `听雨园.zip`](https://github.com/8wswr6cvk7-rgb/tingyuyuan/releases/latest)
   - **Google Drive 备用镜像**：[Google 云端硬盘分享目录](https://drive.google.com/drive/folders/17MUWuVgfobmu84ieF66FV4x5isIN9Ebw)
2. 将压缩包**完整解压**到任意本地文件夹（不要在压缩包内直接双击）。
3. 双击 `听雨园\听雨园.exe` 即可：
   - 无需安装 Node.js 或命令行黑框，自动启动本地静态服务并以独立无地址栏应用窗口打开；
   - 关闭窗口后后台本地服务会自动安全退出，不残留进程；
   - **首次启动提示**：显卡首次编译 121 个 WebGL2 着色器约需 **1～3 分钟**，编译结果会自动缓存在本机用户目录，之后再次打开会显著加快。

### 系统环境要求
- **操作系统**：Windows 10 / 11（64 位）
- **浏览器内核**：系统自带 Microsoft Edge 或已安装 Google Chrome（需开启硬件加速 / WebGL2）
- **内存建议**：**16 GB 及以上**（8 GB 设备建议直接切换至「极速」档）

---

## 三、不同画质档位与推荐机型 / 显卡（重点参考）

程序首次启动会自动检测本机 GPU 并匹配默认档位，你也可以随时在画面**右下角下拉框**手动切换（切换后会自动刷新并记住选择），并可配合右侧 **「稳帧」** 开关启用动态分辨率缩放（DRS）：

| 画质档位 | 核心画面规格 | 推荐显卡 / 典型机型 |
| :--- | :--- | :--- |
| **极速 (`low`)** | 1024 阴影、直通渲染管线（关闭后处理与池面倒影）、低档假山与轻量植被、默认开启稳帧 | **老旧轻薄本 / 办公本 / 入门核显与老独显**<br>• Intel UHD 620 / 630 / 730 / 770、低功耗 Iris Xe<br>• AMD Vega 6 / 7 / 8、Radeon 660M<br>• NVIDIA MX250 / MX350 / MX450、GTX 1050 |
| **流畅 (`med`)**<br>*(核显默认推荐)* | 2048 阴影、轻量泛光 + AgX 电影色调、**完整保留池面实时倒影 / 江南苔痕风化 / 夜灯辉光**、默认开启稳帧<br>*（实测 Radeon 860M 院内漫步约 35 FPS）* | **主流高性能核显轻薄本 / 全能本 / 入门独显**<br>• AMD Radeon 680M / 780M / **860M** / 880M / 890M（锐龙 6800H / 7840H / 8845H / AI 7 350 / AI 9 HX 370 轻薄本）<br>• Intel Arc 核显（酷睿 Ultra 1/2 代 125H / 155H / 225H / 258V 等）<br>• NVIDIA GTX 1650 / 1660、RTX 2050 / RTX 3050 笔记本 |
| **均衡 (`high`)** | 4096 阴影、2× MSAA、GTAO 环境光遮蔽、体积雾、雨后地面反光、视差贴图（POM）、**100% 全精度太湖石假山与真叶古树** | **中端独显游戏本 / 台式机（建议 6～8 GB 及以上显存）**<br>• NVIDIA RTX 3060 / 4050 / 4060 / 5060、RTX 2060 Super / 2070<br>• AMD RX 6600 / 6700 XT / 7600<br>• Intel Arc A750 / B580 |
| **极致 (`ultra`)** | 8192（8K）阴影、4× MSAA、24 采样 GTAO、26 盏实时点光源、GI + 体积雾 + SSR 反射 + 时序抗锯齿 + 24 层 POM、1.5× 渲染缩放（对齐原版全特效） | **旗舰级独显（建议 12 GB 及以上显存）**<br>• 桌面端：RTX 3080 / 3090 / 4070 Ti Super / 4080 / 4090 / 5080 / 5090；RX 7900 XT / XTX<br>• 笔记本：满血版 RTX 4080 / 4090 / 5080 / 5090 |

> **小贴士**：核显轻薄本（如 Radeon 780M / 860M）切到「均衡 (`high`)」后会开启 3360 万面的全量真叶树丛与 GTAO / 体积雾，帧率会明显下降；日常游览推荐停留在 **「流畅 (`med`)」+「稳帧」**，画质与流畅度最平衡。

---

## 四、游园操作说明

- **鼠标左键拖动**：旋转视角
- **鼠标滚轮**：缩放远近
- **鼠标右键拖动**：平移视角
- **`WASD` / 方向键**：进入「漫游」模式第一人称行走（带地面高度与建筑碰撞）
- **快捷键**：`N` 切换昼夜 · `V` 切换漫游 · `C` 21 镜自动运镜 · `M` 环境声景开关 · `F` 全屏

---

## 五、本 Fork 相比原作的主要改动

1. **离线预烘焙资产管线（省去每次打开几分钟的 CPU 实时造景）**
   - 将原版启动时现场生成的 PBR 材质离线烘焙为 **133 张 KTX2 / BC7 GPU 硬件压缩纹理**（显著降低显存带宽与内存占用）；
   - 预烘焙 WebP 地形与古树叶图集、高/低两档太湖石假山，以及 5 个静态几何网格包（`hall_frame`、`terrain`、`trees_hi`、`trees_lo`、`walls`）；
   - *注：约 415 MB 的预烘焙二进制资产不提交进 Git 代码树，已随成品打包至 GitHub Releases。*
2. **四档画质分级 + 稳帧动态分辨率（`src/core/quality.js`）**
   - 自动探测 GPU 能力，在 `low` / `med` / `high` / `ultra` 四档间按需分级调节阴影分辨率、后处理管线、实时点光源、池面/地面反射、植被叶卡与室内远景细节；
   - 新增实时 FPS 显示与 DRS 动态渲染缩放。
3. **Windows 原生零黑框启动器（`launcher/Launcher.cs`）**
   - 仅 10 KB 的原生 C# 启动器（内置轻量 HTTP 静态服务，固定本地端口并持久化 Edge/Chrome 独立 Profile 以保留 D3D11 着色器缓存与画质设置，窗口关闭即自动退出）。
4. **实机兼容性与 Bug 修复**
   - 修复了 `src/modules/trees/mesh.js` 中 `branchWind()` 复用 `st._br` 与树枝生长配置字段重名导致的 `windBr` 异常问题，并在预烘焙加载路径中加入保护；
   - 修复了多处离屏 2D Canvas 缺少 `{ willReadFrequently: true }` 导致核显 GPU↔CPU 回读阻塞的问题；
   - 修复了 `main.js` 中室内材质克隆触发 `userData` 纹理序列化卡顿的问题。

---

## 六、自行编译启动器（可选）

仓库源码树保持轻量纯净（不含 415 MB 预烘焙资产）。如需单独重新编译 Windows 启动器 `听雨园.exe`（无需安装 Visual Studio，直接调用系统内置 .NET 编译器）：

```powershell
.\launcher\build.ps1
```

---

## 七、贡献者与致谢（Contributors & Credits）

- **原作者**：**[@Wode44398](https://github.com/Wode44398)** — 创作了《听雨园》全部园林建筑、山水植被、天气光影、交互漫游与环境声景（[原仓库](https://github.com/Wode44398/tingyuyuan)）
- **本 Fork 适配与优化贡献者**：
  - **Michael Cao ([@8wswr6cvk7-rgb](https://github.com/8wswr6cvk7-rgb))** — 核显优化方案设计、实机测试验证、体验调优与版本维护
  - **Gemini (Google Antigravity)** — 离线预烘焙管线实现、四档画质与稳帧适配、原生启动器开发与实机问题排查修复

---

## 八、开源协议（License）

本项目完整沿用原仓库的 **[MIT License](./LICENSE)**，第三方开源声明详见 **[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)**。
