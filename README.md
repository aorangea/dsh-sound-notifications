# DSH 音效通知（dsh-sound-notifications）

DSH 桌面客户端切到别的窗口后，任务完成、助手提问或等待授权时可能错过提示。本插件监听 `ctx.uiSession.sessionStatus` 播放提示音，并在 DSH 设置中提供「音效通知」页：三类事件默认可播放 WebAudio 备用合成音，也可以上传或手动放入自己的音频，支持试听、调节音量、选择音效和删除。

> 本仓库只包含插件代码与文档，**不附带任何提示音音频文件**。需要的音效请自行准备并上传到本机音效库，或使用内置备用合成音。

## 三种事件与默认音

| 事件 | 触发 | 默认备用合成音 |
| --- | --- | --- |
| 任务完成 `completion` | `running: true → false` 或未读完成标记出现 | 上行三音 |
| 助手提问 `question` | `question`，以及其他非授权待答交互 | 下行两音 |
| 授权 / 计划确认 `approval` | `approval`、`plan-review` 阻塞 | 急促三音 |

- 音效库里的文件都是普通用户音频，不区分任何内置类别。
- 旧版配置中的 `orca` 文件绑定会回退到对应事件的备用合成音；当前配置文件版本为 1。
- 初次挂载时已有的待答和完成状态不会补响。
- 同一个任务 `running` 结束与 `completionUnread` 标记若分两次到达，只响一次；下一次运行开始后才重新布防。
- `origin === 'subagent'` 的后台子代理任务完成不响，避免多个子代理轮番完成时连续鸣响；但子代理的授权或提问仍会响。
- 同一时刻出现多个信号时只取优先级最高的一类：授权 > 提问 > 完成；连续事件会在音频时间线上排队，不叠在一起。
- 浏览器要求一次用户手势才能解锁声音：页面加载或重载后，先点一下或按一下键，之后的音效才能播放。这是浏览器的自动播放限制。
- 音频文件读取或解码失败时回退到对应事件的备用合成音，不会变成静默。
- 插件停用时移除状态监听、窗口事件和调试入口，并关闭 AudioContext。

## 安装

要求 DSH 0.3.x、Node.js 20+。把本仓库放到本机插件目录，例如 `~/.dsh/plugins/dsh-sound-notifications`，然后在 DSH profile 的 `package.json` 里添加依赖：

```jsonc
{
  "dependencies": {
    "dsh-sound-notifications": "link:C:\\Users\\<你的用户名>\\.dsh\\plugins\\dsh-sound-notifications"
  }
}
```

安装依赖后，将 `dsh-sound-notifications` 加入该 profile 的 `dsh.profile.bundles`，重启或重载 DSH。

## 在设置页使用

打开 DSH 的 **设置 → 音效通知**：

1. 顶部可开启/静音自动提示，并拖动音量滑块（备用合成音和音效库文件共用一个音量）。
2. 「三种事件的音效」里，每类事件都有一个下拉框：默认选中备用合成音，也可选音效库里的音频文件。点「试听」立即播放当前选择；点「恢复默认」把该事件改回备用合成音。
3. 「音效库」里点 **上传音频** 可一次选择多个文件（WAV / MP3 / OGG / M4A / AAC / FLAC / OPUS / WebM，单个不超过 8 MB，最多 200 个文件）。上传后在事件下拉框中选择即可生效，无需重启 DSH。
4. 也可以直接把音频文件放进下面的目录，再点 **刷新列表**。目录中每个文件有独立的「试听」和「删除」按钮；删除正在被事件使用的文件时，该事件自动恢复备用合成音。
5. 页面会把实际目录显示在「手动放置目录」下，可点「复制路径」。**目录是 DSH Host 侧的真实路径，不是浏览器沙箱路径。**

默认目录（Windows）：

```text
C:\Users\<用户名>\.dsh\sound-notifications\sounds
```

其他系统为 `~/.dsh/sound-notifications/sounds`。也可以通过环境变量 `DSH_SOUND_NOTIFICATIONS_DIR` 指定完整目录。配置保存在同级的 `config.json`，不需要手工编辑。

## 浏览器控制台调试

插件启用后在页面暴露 `window.__dshSoundNotifications`：

```js
__dshSoundNotifications.getAudioState()        // "locked" | "running" | "suspended" | "closed" | "unavailable"
__dshSoundNotifications.test('completion')     // 试听当前选择对应的合成音/文件
__dshSoundNotifications.getState()             // 当前音效库、目录、配置
__dshSoundNotifications.refreshHostState()     // 重新读取 Host 状态
__dshSoundNotifications.setVolume(0.35)        // 0–1，默认 0.55
__dshSoundNotifications.setEnabled(false)      // 静音自动提示
__dshSoundNotifications.setSound('question', { source: 'file', name: 'ding.mp3' })
__dshSoundNotifications.preview('question')    // 试听当前选择
__dshSoundNotifications.previewFile('ding.mp3') // 试听音效库中的指定文件
```

若 `getAudioState()` 是 `locked`，在页面上点一下即可解锁。`unavailable` 表示当前环境没有 WebAudio，插件会安静跳过，不影响任务本身。

## Host 接口

Host 半通过 `ctx.connection.fetch.register` 注册 5 条经过 DSH Connection 鉴权的同源接口，Web 与 Desktop 共用：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/sound-notifications/state` | 当前配置、音效库、目录、上限 |
| GET | `/api/sound-notifications/file?name=...` | 读取音效库音频文件（`audio/*`） |
| POST | `/api/sound-notifications/config` | 保存开关、音量、各事件音效 |
| POST | `/api/sound-notifications/upload` | 上传音频（JSON：`{ name, data: base64 }`） |
| POST | `/api/sound-notifications/delete` | 删除音频并回退引用它的配置 |

接口只接受音效库中的安全文件名，单次上传上限 8 MB，单文件读取上限 24 MB。

## 测试

使用 Node 内置测试运行器，覆盖客户端状态监听、去重、优先级、试听与降级、音效库文件选择与回退，以及 Host 存储/路由（默认目录、上传、重名、持久化、删除回退、旧配置兼容、路径穿越、大小限制、并发上传）：

```powershell
npm test
```

## License

[MIT](./LICENSE)
