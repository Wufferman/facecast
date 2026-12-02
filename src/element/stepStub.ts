// The <facecast-viewer> embed does not bundle the 7.6 MB OpenCascade decoder.
export async function loadStep(): Promise<never> {
  throw new Error('STEP models are not supported in <facecast-viewer>.');
}
