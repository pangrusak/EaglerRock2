export const ELF = Object.freeze({
  MAGIC: [0x7f, 0x45, 0x4c, 0x46], CLASS64: 2, DATA_LITTLE_ENDIAN: 1, VERSION_CURRENT: 1,
  ET_EXEC: 2, ET_DYN: 3, EM_AARCH64: 183, PT_NULL: 0, PT_LOAD: 1, PT_DYNAMIC: 2,
  PT_INTERP: 3, PT_TLS: 7, PT_GNU_RELRO: 0x6474e552, PF_X: 1, PF_W: 2, PF_R: 4
});

export class ElfFormatError extends Error {
  constructor(message, details = {}) { super(message); this.name = 'ElfFormatError'; this.details = details; }
}
