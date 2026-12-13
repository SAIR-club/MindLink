/** What a waiting line says after `seconds`: the plain words at first, then how long it has been. */
export function waitingLine(text: string, afterFive: string, seconds: number): string {
  return seconds < 5 ? text : `${afterFive}（已 ${seconds} 秒）`
}
