/**
 * LoupeMachine: one managed machine.
 *
 * The engine's exports act on the "current" instance, so every operation
 * here selects its own instance first; machines can coexist without
 * stepping on each other's cpu state. The default instance (handle 0) is
 * lazily created and never destroyed; every other handle owns a full
 * machine and must be destroyed by its caller.
 */
import {
  decodeEngineVersion,
  unpackExit,
  ExitKind,
  type EngineExports,
  engineCapabilities,
  type EngineCapabilities,
  type EngineVersion,
  type RunStatus,
} from './abi'
import { BootRefusedError, SnapshotMismatchError } from './errors'
import { SNAPSHOT_ENGINE_NAME, encodeSnapshot, parseSnapshot, snapshotMismatch } from './snapshot'

/** The Cinux image pair: kernel binary and ext2 root volume. */
export interface CinuxImages {
  kernel: Uint8Array
  disk: Uint8Array
}

/** One `run` outcome: exit status plus instructions retired in this call. */
export interface RunOutcome extends RunStatus {
  retired: number
}

/** Serial policy belongs to the guest program, not its image format. */
export interface SerialOptions {
  lineEnding?: 'cr' | 'lf'
}

type SnapshotExports = Required<
  Pick<EngineExports, 'mf_snapshot_format_version' | 'mf_snapshot' | 'mf_restore'>
>

export class LoupeMachine {
  private readonly handle: number
  readonly capabilities: Readonly<EngineCapabilities>
  private destroyed = false

  private constructor(
    private readonly engine: EngineExports,
    handle: number,
    private readonly serial: SerialOptions,
  ) {
    this.handle = handle
    this.capabilities = Object.freeze(engineCapabilities(engine))
  }

  /** The default instance (lazy, never destroyed); single-machine pages use this. */
  static default(engine: EngineExports, serial: SerialOptions = {}): LoupeMachine {
    return new LoupeMachine(engine, 0, serial)
  }

  /** A standalone instance; must be destroyed. Zero `ramSize`/`window` select the artifact defaults. */
  static create(
    engine: EngineExports,
    ramSize = 0,
    window = 0,
    serial: SerialOptions = {},
  ): LoupeMachine {
    const handle = engine.mf_instance_create(ramSize, window)
    if (handle === 0) throw new Error('The engine refused the requested RAM size or window.')
    return new LoupeMachine(engine, handle, serial)
  }

  /** Artifact-level info (shared by all instances). */
  get engineVersion(): EngineVersion {
    return decodeEngineVersion(this.engine.mf_engine_version())
  }

  get guestRamBase(): number {
    return (this.engine.mf_guest_ram_base?.() ?? 0) >>> 0
  }

  private snapshotEngine(): SnapshotExports {
    if (!this.capabilities.snapshots) throw new Error('This engine does not support snapshots.')
    return this.engine as SnapshotExports
  }

  get snapshotFormatVersion(): number {
    return this.snapshotEngine().mf_snapshot_format_version()
  }

  get guestRamSize(): number {
    return this.engine.mf_guest_ram_size()
  }

  /** Linear framebuffer placement in guest-physical memory. */
  get lfb(): { base: number; size: number } {
    return { base: this.engine.mf_lfb_base(), size: this.engine.mf_lfb_size() }
  }

  /** Retired instruction count (exact below 2^53). */
  get icount(): number {
    this.use()
    return Number(this.engine.mf_icount())
  }

  /** Current RIP, read as two halves. */
  get rip(): number {
    this.use()
    return (this.engine.mf_rip_low() >>> 0) + (this.engine.mf_rip_high() >>> 0) * 0x1_0000_0000
  }

  private use(): void {
    this.assertAlive()
    if (this.engine.mf_instance_use(this.handle) !== 1) {
      throw new Error(`Instance ${this.handle} does not exist (destroyed?).`)
    }
  }

  private assertAlive(): void {
    if (this.destroyed) {
      throw new Error('This machine was destroyed and can no longer be used.')
    }
  }

  /** Copy an image into the engine heap; the caller keeps the pointer. */
  upload(bytes: Uint8Array): number {
    this.assertAlive()
    const ptr = this.engine.malloc(bytes.length) >>> 0
    if (ptr === 0) {
      throw new Error(`malloc(${bytes.length}) failed: engine heap exhausted.`)
    }
    new Uint8Array(this.engine.memory.buffer, ptr, bytes.length).set(bytes)
    return ptr
  }

  /** Free a pointer obtained from `upload`. */
  release(ptr: number): void {
    this.engine.free(ptr)
  }

  /**
   * Boot from images already uploaded to the engine heap. Split from
   * `upload` because a single multi-hundred-MiB copy freezes the tab;
   * pages yield to the main thread between uploads.
   */
  bootUploaded(kernelPtr: number, kernelLen: number, diskPtr: number, diskLen: number): void {
    try {
      this.use()
      if (!this.engine.mf_boot_cinux) throw new Error('Engine does not export mf_boot_cinux.')
      if (this.engine.mf_boot_cinux(kernelPtr, kernelLen, diskPtr, diskLen) !== 1) {
        throw new BootRefusedError()
      }
    } finally {
      this.release(kernelPtr)
      this.release(diskPtr)
    }
  }

  /** Boot a standalone ELF through the selected engine's loader. */
  bootElf(elf: Uint8Array): void {
    this.use()
    if (!this.engine.mf_boot_elf) throw new Error('Engine does not export mf_boot_elf.')
    if (elf.length === 0) throw new BootRefusedError('elf')
    const ptr = this.upload(elf)
    try {
      if (this.engine.mf_boot_elf(ptr, elf.length) !== 1) throw new BootRefusedError('elf')
    } finally {
      this.release(ptr)
    }
  }

  /** Current identity triple; snapshots pin the same values. */
  private versionTriple(): { engine: string; engineVersion: string; snapshotFormat: number } {
    const { major, minor, patch } = this.engineVersion
    return {
      engine: SNAPSHOT_ENGINE_NAME,
      engineVersion: `${major}.${minor}.${patch}`,
      snapshotFormat: this.snapshotFormatVersion,
    }
  }

  /**
   * Save the full machine state as a portable snapshot container.
   * Throws SnapshotUnsupportedError on engine builds whose snapshot
   * export cannot leave the guest RAM (see that error).
   */
  snapshot(): Uint8Array {
    this.use()
    const engine = this.snapshotEngine()
    const need = Number(engine.mf_snapshot(0, 0))
    const ptr = this.engine.malloc(need)
    try {
      const written = Number(engine.mf_snapshot(ptr, need))
      if (written === 0) {
        throw new Error('The engine failed to write the snapshot.')
      }
      const blob = new Uint8Array(this.engine.memory.buffer, ptr, written).slice()
      const triple = this.versionTriple()
      return encodeSnapshot(
        {
          engine: triple.engine,
          engineVersion: triple.engineVersion,
          snapshotFormat: triple.snapshotFormat,
          ramSize: this.guestRamSize,
          savedAt: new Date().toISOString(),
        },
        blob,
      )
    } finally {
      this.engine.free(ptr)
    }
  }

  /**
   * Restore a container produced by `snapshot`. Refuses snapshots whose
   * version triple does not match this engine; the machine is untouched
   * when the header or the engine rejects the blob.
   */
  restore(bytes: Uint8Array): void {
    this.use()
    const engine = this.snapshotEngine()
    const { header, blob } = parseSnapshot(bytes)
    const mismatch = snapshotMismatch(header, this.versionTriple())
    if (mismatch !== null) {
      throw new SnapshotMismatchError(mismatch)
    }
    const ptr = this.upload(blob)
    try {
      const rc = engine.mf_restore(ptr, blob.length)
      if (rc !== 0) {
        throw new Error(`Engine refused to restore the snapshot (reason ${rc - 1}).`)
      }
    } finally {
      this.engine.free(ptr)
    }
  }

  /** One-shot boot (small images and tests; large images go through upload + bootUploaded). */
  boot(images: CinuxImages): void {
    if (!this.capabilities.bootCinux) throw new Error('Engine does not export mf_boot_cinux.')
    const kernelPtr = this.upload(images.kernel)
    let diskPtr: number
    try {
      diskPtr = this.upload(images.disk)
    } catch (error) {
      this.release(kernelPtr)
      throw error
    }
    this.bootUploaded(kernelPtr, images.kernel.length, diskPtr, images.disk.length)
  }

  /** Reset the cpu (entry, stack top); guest RAM contents stay as they are. */
  reset(entry: number, stackTop: number): void {
    this.use()
    this.engine.mf_reset(entry, stackTop)
  }

  /** Run up to `budget` instructions. */
  run(budget: number | bigint): RunOutcome {
    this.use()
    const before = this.engine.mf_icount()
    const packed = this.engine.mf_run(BigInt(budget))
    return {
      ...unpackExit(packed),
      retired: Number(this.engine.mf_icount() - before),
    }
  }

  /**
   * Read the new part of the serial console. `printed` is the watermark
   * from the previous call; the engine copies the whole console each
   * time, so everything above the watermark is new.
   */
  readConsole(printed: number): { text: string; printed: number } {
    this.use()
    const total = Number(this.engine.mf_serial_tx())
    const cap = Math.max(1 << 16, total)
    const dst = this.engine.malloc(cap) >>> 0
    if (dst === 0) {
      throw new Error(`readConsole: malloc(${cap}) failed.`)
    }
    try {
      const n = Number(this.engine.mf_read_console(dst, cap))
      if (n <= printed) {
        return { text: '', printed }
      }
      const view = new Uint8Array(this.engine.memory.buffer, dst, n).subarray(printed)
      return {
        text: new TextDecoder('utf-8', { fatal: false }).decode(view),
        printed: n,
      }
    } finally {
      this.engine.free(dst)
    }
  }

  /** TermConsole sends CR for Enter. Keep legacy input unchanged unless LF is requested. */
  injectSerial(text: string, lineEnd = false): void {
    this.use()
    const lf = this.serial.lineEnding === 'lf'
    const line = lf ? text.replace(/\r\n?/g, '\n') : text
    for (const byte of new TextEncoder().encode(line)) this.engine.mf_inject_serial(byte)
    if (lineEnd) this.engine.mf_inject_serial(lf ? 0x0a : 0x0d)
  }

  /**
   * Guest-physical memory access (expectation checks in judging).
   * Cinux instances with window zero share RAM. Each cppos instance has
   * private RAM starting at guestRamBase, not a direct linear-memory window.
   */
  writeGuest(paddr: number, bytes: Uint8Array): boolean {
    this.use()
    const src = this.engine.malloc(bytes.length)
    try {
      new Uint8Array(this.engine.memory.buffer, src, bytes.length).set(bytes)
      return this.engine.mf_write_guest(paddr, src, bytes.length) === 1
    } finally {
      this.engine.free(src)
    }
  }

  peek32(paddr: number): number {
    this.use()
    return this.engine.mf_peek32(paddr) >>> 0
  }

  /** Destroy the instance. The default instance is ignored; the machine is unusable after this. */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.engine.mf_instance_destroy(this.handle)
  }

  /** Exit kind name for status lines and logs. */
  static exitName(kind: ExitKind): string {
    return ExitKind[kind] ?? `kind=${kind}`
  }
}
