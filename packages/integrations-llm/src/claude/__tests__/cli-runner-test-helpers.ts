export function ioError(code: string, message: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code })
}
