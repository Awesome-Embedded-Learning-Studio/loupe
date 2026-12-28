import { describe, expect, it, vi } from 'vitest'
import { BootRefusedError, LoupeMachine, type EngineExports } from '../src/index'

// Exercise the ABI even in CI environments without binary artifacts.
function fixture() {
  const memory = new WebAssembly.Memory({ initial: 2 })
  const engine = {
    memory,
    malloc: vi.fn(() => 1024),
    free: vi.fn(),
    mf_instance_use: () => 1,
    mf_instance_create: () => 0,
    mf_boot_elf: vi.fn(() => 1),
    mf_guest_ram_base: () => -2147483648,
    mf_inject_serial: vi.fn(),
    mf_serial_tx: () => 65538n,
    mf_read_console: (ptr: number, cap: number) => {
      new Uint8Array(memory.buffer, ptr + 65536, 2).set([65, 66])
      return BigInt(Math.min(65538, cap))
    },
  }
  const exports = engine as unknown as EngineExports
  return { engine, exports, machine: LoupeMachine.default(exports, { lineEnding: 'lf' }) }
}

describe('cppos-virt ABI', () => {
  it('uploads only the requested view and releases it even on rejection or a trap', () => {
    const { machine, engine } = fixture()
    const elf = new Uint8Array([0, 127, 69, 76, 70]).subarray(1)
    machine.bootElf(elf)
    expect(engine.mf_boot_elf).toHaveBeenCalledWith(1024, 4)
    expect(new Uint8Array(engine.memory.buffer, 1024, 4)).toEqual(elf)
    engine.mf_boot_elf.mockReturnValueOnce(0)
    expect(() => machine.bootElf(elf)).toThrow(BootRefusedError)
    engine.mf_boot_elf.mockImplementationOnce(() => {
      throw new Error('trap')
    })
    expect(() => machine.bootElf(elf)).toThrow('trap')
    expect(engine.free).toHaveBeenCalledTimes(3)
    expect(() => machine.bootElf(new Uint8Array())).toThrow(BootRefusedError)
    expect(engine.malloc).toHaveBeenCalledTimes(3)
  })

  it('reports unsigned physical addresses and refuses unsupported operations early', () => {
    const { machine, engine, exports } = fixture()
    expect(machine.capabilities).toEqual({ bootElf: true, bootCinux: false, snapshots: false })
    expect(machine.guestRamBase).toBe(0x80000000)
    expect(() => LoupeMachine.create(exports, 1)).toThrow('RAM')
    expect(() => machine.snapshot()).toThrow('support snapshots')
    expect(() => machine.restore(new Uint8Array())).toThrow('support snapshots')
    expect(() => machine.boot({ kernel: new Uint8Array(), disk: new Uint8Array() })).toThrow(
      'mf_boot_cinux',
    )
    expect(engine.malloc).not.toHaveBeenCalled()
  })

  it('sends one LF for Enter, pasted CRLF and lineEnd, and encodes text as UTF-8', () => {
    const { machine, engine } = fixture()
    machine.injectSerial('\r')
    machine.injectSerial('a\r\nb')
    machine.injectSerial('雪', true)
    expect(engine.mf_inject_serial.mock.calls.flat()).toEqual([
      ...new TextEncoder().encode('\na\nb雪\n'),
    ])
  })

  it('does not infer the guest or its line ending from the available boot methods', () => {
    const { engine, exports } = fixture()
    const dual = LoupeMachine.default({ ...exports, mf_boot_cinux: () => 1 })
    expect(dual.capabilities).toEqual({ bootElf: true, bootCinux: true, snapshots: false })
    dual.injectSerial('a', true)
    expect(engine.mf_inject_serial.mock.calls.flat()).toEqual([97, 13])
  })

  it('continues to read new output past 64 KiB without replaying old data', () => {
    const { machine } = fixture()
    expect(machine.readConsole(65536)).toEqual({ text: 'AB', printed: 65538 })
    expect(machine.readConsole(65538)).toEqual({ text: '', printed: 65538 })
  })
})
