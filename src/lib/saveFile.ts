/**
 * Hand a generated file to the user.
 *
 * On phones (coarse pointer) with file sharing, open the share sheet: in an
 * iOS home-screen app that is the reliable way to reach "Save to Files" —
 * blob downloads there are flaky. Everywhere else, a plain download.
 *
 * Must be called synchronously from the click handler: the share sheet needs
 * the tap's user activation, which an awaited database read can outlive.
 */
export async function saveFile(contents: string, filename: string, type: string): Promise<void> {
  const file = new File([contents], filename, { type })
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  if (coarse && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return
    } catch (err) {
      // Dismissing the share sheet isn't an error. Anything else: fall back to a download.
      if (err instanceof DOMException && err.name === 'AbortError') return
    }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.append(a)
  a.click()
  a.remove()
  // Give the browser a moment to start the download before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
