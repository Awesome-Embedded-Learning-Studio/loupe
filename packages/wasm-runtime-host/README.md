# @aels/wasm-runtime-host

micro-forge wasm 引擎的 TypeScript 宿主层。无框架、无 DOM：引擎加载带 ABI 检查、机器生命周期、运行循环按指令预算步进、串口数据流、资产缓存（内存或 OPFS），以及一套让引擎跑在 worker 里的消息协议。

## 安装

```sh
pnpm add @aels/wasm-runtime-host
```

## 入口

| 入口       | 内容                                                                                  |
| ---------- | ------------------------------------------------------------------------------------- |
| `.`        | 全部公共 API：`loadEngine`、`LoupeMachine`、`EngineClient`、`judgeSerial`、缓存后端等 |
| `./worker` | 引擎侧绑定：`EngineWorkerLogic`、`bindEngineWorker`，给 worker 薄壳用                 |

## worker 薄壳

worker 脚本放在站点自己的源码树里，路径相对站点模块，打包器才能把它打进产物：

```ts
// src/engine-worker.ts
import { EngineWorkerLogic, bindEngineWorker } from '@aels/wasm-runtime-host/worker'
import { OpfsCacheBackend } from '@aels/wasm-runtime-host'

const logic = new EngineWorkerLogic((event) => self.postMessage(event), {
  backend: new OpfsCacheBackend(),
})
bindEngineWorker(logic, self)
```

页面侧用 `EngineClient` 连 worker：构造时传 worker 实例和 handlers，boot、run、pause、inject 走消息协议，feed 与下载进度走回调。仓库 demo 目录的 App.vue 是完整示例。

## 从 ELF 启动

`load` 返回引擎实际导出的能力。`bootElf`、`bootCinux`、`snapshots` 各自独立，同一份引擎可以提供多种入口。没有对应入口时，worker 会在下载镜像之前报错。直接调用底层 `EngineExports` 时也要检查可选函数是否存在。

```ts
const loaded = await client.load(engineUrl, { lineEnding: 'lf' })
if (!loaded.capabilities.bootElf) throw new Error('该引擎不支持 ELF 启动')
await client.bootElf(elfUrl)
await client.run()
```

`client.bootElf` 接受 URL 或 `Uint8Array`。URL 由 worker 下载并复用缓存，建议传绝对 URL。已有的 `bootUrls(kernelUrl, diskUrl)` 和 `bootBytes(kernel, disk)` 继续用于 Cinux。直接操作引擎时，可以用 `LoupeMachine.default(engine, { lineEnding: 'lf' }).bootElf(bytes)`。

串口默认使用 CR。设置 `lineEnding: 'lf'` 后，键盘回车和粘贴的 CRLF 转成 LF，`inject(text, true)` 也会追加 LF。串口设置取决于客体程序，与 ELF 格式无关。`loaded.ramBase` 和 `loaded.ramSize` 给出客体物理内存范围，读写请使用机器接口，不要把物理地址当成 Wasm 指针。

组件封装见
[@aels/loupe-ui](https://github.com/Awesome-Embedded-Learning-Studio/loupe/tree/main/packages/ui)。

## License

MIT
