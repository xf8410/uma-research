# 自建 UI 走网页/HTML 是错误方向（已废弃）

## 结论

早期试过用 **HTML/WebView 自建大厅界面**：写 `lobby.html` 等页面，再用 WebView 或浏览器承载，
试图绕过原生 UI 的排版工作量。

**这条路已被判定为错误方向，不再采用。** 现行做法是原生 GLES 渲染 + 官方 UI 图集，
理由见下。

## 为什么错

1. **画不出来官方资源**。官方 UI 图集是 ASTC 6×6，WebView 里的 `<img>` 无法直接吃 ASTC；
   要么先转 PNG（等于放弃 1:1 与原包直读），要么根本显示不出。原生路径已确认驱动问题并给出 CPU 解码方案。
2. **性能与合成层不对**。3D 角色要与 UI 同屏、共享深度与相机，WebView 是独立合成层，
   做不到与 GL 场景同一帧的正确遮挡与相机跟随。
3. **交互与输入模型不同**。原版 UI 是 Canvas + 自定义点击区域（`CanvasRenderer` 331 个、`Canvas` 10 个），
   用 DOM 重写等于把官方布局数据丢掉重做一遍，且无法复用 `uianimation/flash` 的动效数据。
4. **工程上不可维护**。页面与原生两套状态机并存，登录/体力/任务状态要同步两份。

## 被废弃的文件（保留仅作历史）

```
/sdcard/umameta/frontend/lobby.html
/sdcard/umameta/frontend/lobby_patched.html
/sdcard/umameta/frontend/lobby_old.html
/sdcard/umameta/frontend/lobby_debug.html
/sdcard/umameta/frontend/up/lobby.html
/sdcard/Download/uma-launcher/launcher.html
/sdcard/Download/webview/index.html
/sdcard/Download/webview/explore.html
```

## 现行方向

- 渲染：原生 GLES（`engine/src/render`、`engine/src/gfx`），CPU 解码 ASTC 后 `glTexImage2D`。
- 大厅：3D 场景（`3d/env/home`）+ 官方 UI 图集（`uianimation/*`）+ 场景图解析（`SceneGraph.kt`）。
- 排版数据：来自 `uianimation/flash` 与 `Canvas`/`CanvasRenderer` 组件，不手抄像素。

## 对后来者的提醒

如果你在仓库里看到 `frontend/*.html` 或 `webview/`，它们是**历史遗迹**，不要在此基础上继续开发，
也不要因为「网页能跑」就认为方向可行——它无法显示官方 ASTC UI，也无法与 3D 场景同帧合成。
