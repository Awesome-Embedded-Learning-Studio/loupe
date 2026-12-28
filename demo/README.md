# loupe demo

本地试玩页。引擎跑在 dedicated worker 里(`src/worker.ts` 入口,`EngineClient` 通信),页面只管展示;URL 模式的镜像与引擎走 worker 内的 OPFS 缓存,二次引导不再下载。

另一个页面 `issues.html` 是 `IssueBoard` 的演示:输入任意 `owner/name` 即可把看板指向别的仓库,顶栏可切换明暗配色(组件自带暖纸与琥珀 CRT 两套默认 token)。

## 资产

demo 的 `public/` 不进 git,同时也是三件套的集散地:要往别处部署(如 Cinux 文档站的 `document/public/cinux-lab/`,或 Cinux-Book 的 `site/.vitepress/public/cinux-lab/`)时,直接从这里拷。刷新方式:

```bash
# 引擎仓构建(需要 emsdk;产物在 build-wasm/)
cd ~/micro-forge && cmake -S . -B build-wasm -DMICRO_FORGE_WASM=ON && cmake --build build-wasm
# 三件套拷入 demo(URL 模式默认取这三个名字)
cp ~/micro-forge/build-wasm/engine.wasm demo/public/engine.wasm
cp ~/Cinux/build/kernel/kernel.bin demo/public/kernel.bin
cp ~/Cinux/build/boot/ext2.img demo/public/ext2.img
```

### cppos

在 loupe 仓库根目录，准备好 [micro-forge 的 RV64 引擎和教学内核](https://github.com/Awesome-Embedded-Learning-Studio/micro-forge/tree/main/example/cppos) 后执行：

```bash
mkdir -p demo/public
cp ../micro-forge/build-wasm-rv64/engine-rv64.wasm demo/public/
cp ../micro-forge/build-cppos/ch13-isolation/kernel.elf demo/public/
pnpm dev
```

选择「cppos · RV64」和「URL(缓存)」，点「引导」。出现 `cppos> ` 后输入 `hello`，也可以暂停后点「判题演示」。输入 `exit` 关机。要试其他章节，改选「本地文件」并选择对应的 ELF。前十一章会自行关机，最后两章提供 shell。

演示页从 [presets.json](src/presets.json) 读取可选项、引擎地址、镜像地址、串口设置和判题命令。新章节可以共用引擎地址，换一个 `id`、`label` 和 `elf` 即可。`judge` 可省略。部署到教程站时请用 [LabShell 的资源清单](../packages/ui/README.md)。

### Cinux

两种引导方式:

- **本地文件**:文件选择器读 kernel.bin 与 ext2.img,不经过缓存。
- **URL(缓存)**:默认取 `./kernel.bin` 与 `./ext2.img`,可改;引擎固定 `./engine.wasm`。下载进度显示在状态栏,首次下载后存 OPFS。

页面上直接打字即串口输入(含方向键 ANSI、Ctrl+C);**判题演示**在暂停后可用,对 `echo loupe-judge-demo` 做串口断言。

## 命令

```bash
pnpm dev       # http://127.0.0.1:8090/
pnpm build     # vite build
pnpm typecheck # vue-tsc --noEmit
```
