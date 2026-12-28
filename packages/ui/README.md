# @aels/loupe-ui

面向教程站的 Vue 组件层：串口终端、整机实验外壳和 GitHub issue 卡片墙，配合
[@aels/wasm-runtime-host](https://github.com/Awesome-Embedded-Learning-Studio/loupe/tree/main/packages/wasm-runtime-host)
在浏览器里跑 micro-forge 引擎。

## 安装

```sh
pnpm add @aels/loupe-ui @aels/wasm-runtime-host
```

两个包都要显式安装：worker 薄壳要从根入口和 `./worker` 子路径两边拿导出。样式随组件注入，不需要单独 import CSS。产物按模块分块，只引 IssueBoard 的站点不会带上引擎相关的代码。

## IssueBoard：issue 卡片墙

不碰引擎，浏览器直连 GitHub 公共搜索 API，无 token，带每仓库 5 分钟的会话缓存，限额超了降级成提示条：

```vue
<script setup lang="ts">
import { IssueBoard } from '@aels/loupe-ui'
</script>

<template>
  <IssueBoard repo="Awesome-Embedded-Learning-Studio/loupe" />
</template>
```

## LabShell：整机实验外壳

先写一个 worker 薄壳，放在站点自己的源码树里，路径必须相对站点模块，打包器才能把它打进产物：

```ts
// src/engine-worker.ts
import { EngineWorkerLogic, bindEngineWorker } from '@aels/wasm-runtime-host/worker'
import { OpfsCacheBackend } from '@aels/wasm-runtime-host'

const logic = new EngineWorkerLogic((event) => self.postMessage(event), {
  backend: new OpfsCacheBackend(),
})
bindEngineWorker(logic, self)
```

页面里递上 manifest 地址和 worker 工厂：

```vue
<script setup lang="ts">
import { LabShell } from '@aels/loupe-ui'

const createWorker = () =>
  new Worker(new URL('./engine-worker.ts', import.meta.url), { type: 'module' })
</script>

<template>
  <LabShell manifest="/lab/manifest.json" :create-worker="createWorker" />
</template>
```

manifest 是一份静态 JSON，构建期生成，描述引擎和若干内核/磁盘组合：

```json
{
  "engine": { "url": "/lab/engine.wasm", "bytes": 1048576, "md5": "…" },
  "presets": [
    {
      "id": "linux-6.6",
      "label": "Linux 6.6 + ext2",
      "kernel": { "url": "/lab/kernel.bin", "bytes": 2048, "md5": "…" },
      "disk": { "url": "/lab/ext2.img", "bytes": 8388608, "md5": "…" }
    }
  ]
}
```

每个预设可以指定自己的 `engine`，省略时沿用顶层引擎。启动材料二选一：`kernel` 和 `disk` 配对使用，或单独提供 `elf`。`id` 和 `label` 只用于选择和显示。下面的例子可以追加到上面清单的 `presets` 数组中。发布时按实际文件生成大小和摘要。

```json
{
  "id": "isolation",
  "label": "cppos 第十三章",
  "engine": {
    "url": "/lab/engine-rv64.wasm",
    "bytes": 23194,
    "md5": "5cd1e2527db6e8f7b0308cd2e9c4d530"
  },
  "elf": {
    "url": "/lab/ch13/kernel.elf",
    "bytes": 309928,
    "md5": "038cbe43b83086acd521e1898d869990"
  },
  "serial": { "lineEnding": "lf" }
}
```

组件只加载当前预设的引擎和镜像。切换运行中的预设会终止旧 worker 并清空终端。正常关机后可以重新启动，只有暂停后才能继续。资源缓存按 URL 区分，更新文件时请使用带版本的 URL。

## 进阶：自己拼界面

`TermConsole`、`loadRepoIssues`、`keyToBytes` 等导出可以单独拿。仓库 demo 目录的 App.vue 用 TermConsole 和 EngineClient 自己拼了一个控制台页面，可以当参考。

## License

MIT
