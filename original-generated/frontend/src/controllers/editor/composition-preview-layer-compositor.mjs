export function compositeImageDataLayer(
  destinationContext,
  layerCanvas,
  layerContext,
  pixels,
) {
  if (
    destinationContext.canvas.width !== pixels.width ||
    destinationContext.canvas.height !== pixels.height ||
    layerCanvas.width !== pixels.width ||
    layerCanvas.height !== pixels.height
  ) {
    throw new RangeError("Composition layers must use the same canvas dimensions.");
  }

  layerContext.putImageData(pixels, 0, 0);
  destinationContext.globalAlpha = 1;
  destinationContext.globalCompositeOperation = "source-over";
  destinationContext.filter = "none";
  destinationContext.drawImage(layerCanvas, 0, 0);
}
