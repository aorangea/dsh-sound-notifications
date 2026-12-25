# DSH 通知（dsh-notifications）

当前 DSH 桌面客户端切到别的窗口后，任务完成、助手提问或等待授权时没有声音和视觉提醒。这个插件监听 `ctx.uiSession.sessionStatus`，提供三类通知能力：提示音、Windows 任务栏图标闪烁、以及会话 / 工作区标题闪烁；并在 DSH 设置中提供「通知」页。

v0.6.0 起，原 `dsh-sound-notifications` 插件更名为 `dsh-notifications`，同时把原先位于 `dsh-session-manager` 中的会话标题闪烁提醒迁移到这里，由同一套状态订阅统一驱动。

## 三种事件与默认音

| 事件 | 触发 | 默认备用合成音 |
| --- | --- | --- |
| 任务完成 `completion` | `running: true → false` 或未读完成标记出现 | 上行三音 |
| 助手提问 `question` | `question`，以及其他非授权待答交互 | 下行两音 |
| 授权 / 计划确认 `approval` | `approval`、`plan-review` 阻塞 | 急促三音 |

- 音效库里的文件都是普通用户音频，不区分「Orca 提示音」等内置类别，也不随插件打包提示音。
- 插件不提供 `/bundled` 接口；旧的 `orca` 绑定会回退到对应事件的备用合成音，配置文件版本为 1。
- 初次挂载时已有的待答和完成状态不会补响。
- 同一个任务 `running` 结束与 `completionUnread` 标记若分两次到达，只响一次；下一次运行开始后才重新布防。
- `origin === 'subagent'` 的后台子代理任务完成不响，避免多个子代理轮番完成时连续鸣响；但子代理的授权或提问仍会响。
- 同一时刻出现多个信号时只取优先级最高的一类：授权 > 提问 > 完成；连续事件会在音频时间线上排队，不叠在一起。
- 浏览器要求一次用户手势才能解锁声音：页面加载或重载后，先点一下或按一下键，之后的音效才能播放。这是浏览器的自动播放限制。
- 音频文件读取或解码失败时回退到对应事件的备用合成音，不会变成静默。
- 插件停用时移除状态监听、窗口事件和调试入口，并关闭 AudioContext。

## 标题闪烁提醒

从 `dsh-session-manager` 迁移而来，在左侧会话列表和项目列表中直接给标题文字加循环闪烁动画，不修改会话本身的状态：

- 待处理（红色闪烁）：会话存在 `pendingInteraction`（助手提问、等待授权或计划确认等任何待答交互）。
- 刚完成（琥珀色闪烁）：会话 `completionUnread` 或 `completionFailed` 为真。
- 同一会话同时满足两类时显示待处理；`origin === 'subagent'` 的后台子代理会话和已归档会话不闪烁。
- 工作区（项目）行会聚合其下会话：只要有待处理会话就显示待处理，否则有刚完成会话就显示刚完成；工作区没有 `sessionIds` 时按 `cwd` 与工作区 `path` 归一化匹配兜底。
- 每次状态或会话/工作区列表变化、以及 DOM 重新渲染后都会重新计算；状态被清除（已读、交互已解决、运行重新开始）后动画自动消失。
- 独立于声音开关、音量和任务栏闪烁开关，由设置页「标题闪烁提醒（会话 / 工作区）」或 `titleBlink` 配置单独控制，默认开启。

## 当前 Orca 提示音的存放方式

从本机 Orca 拷贝的 9 个 MP3 已作为普通音效文件放入用户音效目录，可在设置页的音效库中试听、选择、删除，和手动上传的文件没有区别：

```text
C:\Users\cc134.WORKSTATION\.dsh\notifications\sounds
```

文件为 `two-tone.mp3`、`bong.mp3`、`thump.mp3`、`blip.mp3`、`sonar.mp3`、`blop.mp3`、`ding.mp3`、`clack.mp3`、`beep.mp3`。当前配置选择：任务完成 `two-tone.mp3`、助手提问 `ding.mp3`、授权 / 计划确认 `sonar.mp3`。

### 从旧版本迁移

- 数据目录改为 `~/.dsh/notifications`。首次运行时会自动把旧的 `~/.dsh/sound-notifications`（配置、音效库、自上传文件）复制到新目录；旧目录保留作为备份。
- 浏览器端偏好设置和音效选择改用新的 `localStorage` 键；首次保存前会回退读取旧 `dsh-sound-notifications:*` 键，下一次保存自动写入新键。
- Host 路由前缀由 `/api/sound-notifications` 改为 `/api/notifications`，设置页插槽 id 由 `sound-notifications` 改为 `notifications`，调试句柄由 `window.__dshSoundNotifications` 改为 `window.__dshNotifications`。
- 仍可通过环境变量 `DSH_NOTIFICATIONS_DIR` 指定数据目录；未设置时会兼容读取旧的 `DSH_SOUND_NOTIFICATIONS_DIR`。

## 在设置页使用

打开 DSH 的 **设置 → 通知**：

1. 顶部可开启/静音自动提示，拖动音量滑块（备用合成音和音效库文件共用一个音量）；勾选「标题闪烁提醒（会话 / 工作区）」控制标题动画；勾选「任务栏图标闪烁提醒（授权 / 任务完成）」可让 Windows 桌面版在等待授权或任务完成时闪烁任务栏图标。
2. 「三种事件的音效」里，每类事件都有一个下拉框：默认选中备用合成音，也可选音效库里的音频文件。点「试听」立即播放当前选择；点「恢复默认」把该事件改回备用合成音。
3. 「音效库」里点 **上传音频** 可一次选择多个文件（WAV / MP3 / OGG / M4A / AAC / FLAC / OPUS / WebM，单个不超过 8 MB）。上传后在事件下拉框中选择即可生效，无需重启 DSH。
4. 也可以直接把音频文件放进下面的目录，再点 **刷新列表**。每个文件右侧有独立的「试听」和「删除」按钮；删除正在被事件使用的文件时，该事件自动恢复备用合成音。
5. 页面会把实际目录显示在「手动放置目录」下，可点「复制路径」。**目录是 DSH Host 侧的真实 Windows 路径，不是浏览器沙箱路径。**

默认目录：

```text
C:\Users\<用户名>\.dsh\notifications\sounds
```

配置保存在同级的 `config.json`，不需要手工编辑。

## 任务栏闪烁提醒（Windows 桌面版）

- 触发条件：`approval`（等待授权或计划确认）与 `completion`（任务完成）会请求 DSH Desktop 的主窗口持续闪烁；普通提问 `question` 只响音效，不闪烁。
- 闪烁**独立于音效开关和音量**：把自动提示静音或音量调为 0 后，闪烁仍会按开关设置执行；在设置页「任务栏图标闪烁提醒（授权 / 任务完成）」可单独关闭。
- 停止条件：切回 DSH 窗口（窗口获得焦点）、在窗口内点击 / 按键 / 触摸、或插件停用时发送停止请求。启动时已有的待处理状态不会补闪。
- 子代理的完成事件与音效规则一致：后台子代理完成不闪，阻塞的授权仍会闪。
- 实现方式：DSH Desktop 的 Host 插件运行在 Electron Node 模式的子进程中，拿不到 Electron 的 `BrowserWindow`，因此插件带了一个很小的原生助手 `native/dsh-taskbar-flash.exe`（C# / .NET Framework 4.x，调用 `user32!FlashWindowEx`）。它通过 `--pid` 枚举父 Electron 主进程的可见窗口，只对这些窗口发送 `FLASHW_ALL | FLASHW_TIMERNOFG`，不修改 DSH 的 `app.asar`。
- 仅在 **Windows 桌面版 Host**（`win32` + `ELECTRON_RUN_AS_NODE=1` + Electron 运行时）启用。DSH Web 或普通 CLI 环境没有任务栏图标，设置页里的开关仍可见但不会产生效果，也不会报错。
- 原生助手源码在 `native/TaskbarFlash.cs`，可用 `native/build.ps1` 重新编译；缺少 exe 或启动失败时会安静降级，不影响提示音和对话。

## 安装与同步

开发源为本仓库，实际安装目录为 `C:\Users\<用户名>\.dsh\plugins\dsh-notifications`。修改开发源后要同步到安装目录；profile 的依赖、锁文件以及 `node_modules\dsh-notifications` Junction 都指向安装目录。

同步 `index.js`、`client.js`、`flash.js`、`store.js`、`package.json`、`cordis.patch.yml` 或 `native/` 后，需要重启 DSH 桌面版让 Host 端新接口和客户端设置页一起生效。

## 浏览器控制台调试

插件启用后在页面暴露 `window.__dshNotifications`：

```js
__dshNotifications.getAudioState()        // "locked" | "running" | "suspended" | "closed" | "unavailable"
__dshNotifications.test('completion')     // 试听当前选择对应的合成音/文件
__dshNotifications.getState()             // 当前音效库、目录、配置
__dshNotifications.refreshHostState()     // 重新读取 Host 状态
__dshNotifications.setVolume(0.35)        // 0–1，默认 0.55
__dshNotifications.setEnabled(false)      // 静音自动提示
__dshNotifications.setTitleBlink(false)   // 关闭 / 开启标题闪烁
__dshNotifications.setTaskbarFlash(false) // 关闭 / 开启任务栏闪烁
__dshNotifications.flash('approval')      // 手动触发一次（Windows 桌面版）
__dshNotifications.stopFlash()            // 停止正在进行的闪烁
__dshNotifications.setSound('question', { source: 'file', name: 'ding.mp3' })
__dshNotifications.preview('question')    // 试听当前选择
__dshNotifications.previewFile('ding.mp3') // 试听音效库中的指定文件
```

若 `getAudioState()` 是 `locked`，在页面上点一下即可解锁。`unavailable` 表示当前环境没有 WebAudio，插件会安静跳过，不影响任务本身。

## Host 接口

Host 半通过 `ctx.connection.fetch.register` 注册 6 条经过 DSH Connection 鉴权的同源接口，Web 与 Desktop 共用：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/notifications/state` | 当前配置、音效库、目录、上限 |
| GET | `/api/notifications/file?name=...` | 读取音效库音频文件（`audio/*`） |
| POST | `/api/notifications/config` | 保存开关、音量、标题闪烁、任务栏闪烁、各事件音效 |
| POST | `/api/notifications/upload` | 上传音频（JSON：`{ name, data: base64 }`） |
| POST | `/api/notifications/delete` | 删除音频并回退引用它的配置 |
| POST | `/api/notifications/flash` | 任务栏闪烁控制（JSON：`{ action: 'start', kind: 'approval' \| 'completion' }` 或 `{ action: 'stop' }`） |

## 测试

使用 Node 内置测试运行器，覆盖客户端状态监听、去重、优先级、试听与降级、音效库文件选择与回退、旧偏好迁移、会话/工作区标题闪烁与清理、任务栏闪烁请求/关闭/聚焦停止，以及 Host 存储/路由（默认配置、上传、重名、持久化、删除回退、旧 Orca 配置回退、路径穿越、大小限制、并发上传、闪烁接口）和原生助手调度降级：

```powershell
npm test
```
