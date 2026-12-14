package records

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png" // product photos are often PNG
)

// Photos in PDFs (D-193): a quote shows each product's cover photo beside its line. Photos
// are shrunk to a small JPEG first, so a quote stays a light attachment.

// maxThumbPixels: pictures larger than this (40 MP) are never decoded on the server.
const maxThumbPixels = 40_000_000

type pdfImage struct {
	w, h int
	data []byte // JPEG
}

// pdfThumb decodes a JPEG or PNG and returns it as a JPEG at most max px on its long side.
func pdfThumb(raw []byte, max int) (pdfImage, bool) {
	// A small file can claim a huge picture (a "decompression bomb"): check the size first.
	if cfg, _, err := image.DecodeConfig(bytes.NewReader(raw)); err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > maxThumbPixels {
		return pdfImage{}, false
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return pdfImage{}, false
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= 0 || h <= 0 {
		return pdfImage{}, false
	}
	scale := float64(max) / float64(w)
	if h > w {
		scale = float64(max) / float64(h)
	}
	if scale > 1 {
		scale = 1
	}
	nw, nh := int(float64(w)*scale+0.5), int(float64(h)*scale+0.5)
	if nw < 1 {
		nw = 1
	}
	if nh < 1 {
		nh = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := 0; y < nh; y++ {
		for x := 0; x < nw; x++ {
			c := src.At(b.Min.X+int(float64(x)/scale), b.Min.Y+int(float64(y)/scale))
			r, g, bl, a := c.RGBA()
			// Transparent parts of a PNG become white, not black.
			if a < 0xffff {
				f := float64(a) / 0xffff
				r = uint32(float64(r) + (1-f)*0xffff)
				g = uint32(float64(g) + (1-f)*0xffff)
				bl = uint32(float64(bl) + (1-f)*0xffff)
			}
			dst.Set(x, y, color.RGBA{uint8(r >> 8), uint8(g >> 8), uint8(bl >> 8), 0xff})
		}
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, dst, &jpeg.Options{Quality: 82}); err != nil {
		return pdfImage{}, false
	}
	return pdfImage{w: nw, h: nh, data: out.Bytes()}, true
}
