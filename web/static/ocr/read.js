// One disposable worker per image. All URLs are content-hashed assets
// provided by the server. Only the app assets are fetched, never the file.
async function language(url) {
  const res = await fetch(url)
  if (!res.ok) throw Error()
  const data = res.body.pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(data).arrayBuffer())
}

// Normalize browser-supported raster formats and orientation to PNG, keeping
// the bitmap passed to WASM bounded even for long scrolling screenshots.
async function decode(file) {
  const image = await createImageBitmap(file)
  try {
    const { width, height } = image
    const scale = Math.min(
      2,
      Math.max(1, 960 / width),
      Math.sqrt(6000000 / (width * height)),
      8192 / Math.max(width, height),
    )
    const canvas = new OffscreenCanvas(
      Math.round(width * scale),
      Math.round(height * scale),
    )
    const pen = canvas.getContext('2d')
    pen.fillStyle = 'white'
    pen.fillRect(0, 0, canvas.width, canvas.height)
    pen.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await canvas.convertToBlob()
    return {
      bytes: new Uint8Array(await blob.arrayBuffer()),
      width: canvas.width,
    }
  } finally {
    image.close()
  }
}

async function read({ file, assets }) {
  const { bytes, width } = await decode(file)
  importScripts(assets.core)
  const [tess, eng, kor] = await Promise.all([
    TesseractCore({
      locateFile: () => assets.wasm,
      TesseractProgress() {},
      print() {},
      printErr() {},
    }),
    language(assets.eng),
    language(assets.kor),
  ])
  tess.FS.writeFile('/eng.traineddata', eng)
  tess.FS.writeFile('/kor.traineddata', kor)
  tess.FS.writeFile('/input', bytes)
  const api = new tess.TessBaseAPI()
  if (api.Init(null, 'eng+kor', 1, null)) throw Error()
  api.SetVariable('tessedit_pageseg_mode', '11') // Sparse text, including isolated chat bubbles.
  api.SetVariable('user_defined_dpi', '150')
  if (api.SetImageFile(1, 0) || api.Recognize(null)) throw Error()
  const { blocks } = JSON.parse(api.GetJSONText())
  const lines = (blocks ?? []).flatMap((b) =>
    b.paragraphs.flatMap((p) =>
      p.lines.map(({ bbox, text }) => ({ ...bbox, text })),
    ),
  )
  return { width, lines }
}

self.onmessage = async ({ data }) => {
  try {
    self.postMessage(await read(data))
  } catch {
    self.postMessage(null)
  }
}
