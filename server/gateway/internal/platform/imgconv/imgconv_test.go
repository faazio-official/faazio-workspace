package imgconv

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"

	"github.com/gen2brain/avif"
)

func gradient(w, h int) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8(x % 256), uint8(y % 256), uint8((x + y) % 256), 255})
		}
	}
	return img
}

func encodeJPEG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatalf("jpeg: %v", err)
	}
	return buf.Bytes()
}

func TestEncodeDownscalesAndProducesAVIF(t *testing.T) {
	src := encodeJPEG(t, gradient(1600, 1200))
	out, w, h, err := Encode(src, Options{MaxLongEdge: 640, Quality: 50})
	if err != nil {
		t.Fatalf("Encode: %v", err)
	}
	if w != 640 || h != 480 {
		t.Fatalf("want 640x480, got %dx%d", w, h)
	}
	if len(out) < 12 || string(out[4:12]) != "ftypavif" {
		t.Fatalf("output is not an AVIF file (len=%d)", len(out))
	}
	img, err := avif.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("decode back: %v", err)
	}
	if b := img.Bounds(); b.Dx() != 640 || b.Dy() != 480 {
		t.Fatalf("decoded %v", b)
	}
}

func TestEncodeKeepsSmallImageSize(t *testing.T) {
	out, w, h, err := Encode(encodeJPEG(t, gradient(300, 200)), Options{MaxLongEdge: 1600})
	if err != nil {
		t.Fatalf("Encode: %v", err)
	}
	if w != 300 || h != 200 {
		t.Fatalf("want 300x200, got %dx%d", w, h)
	}
	if len(out) == 0 {
		t.Fatal("empty output")
	}
}

func TestEncodeAcceptsPNG(t *testing.T) {
	var buf bytes.Buffer
	if err := png.Encode(&buf, gradient(64, 64)); err != nil {
		t.Fatalf("png: %v", err)
	}
	if _, _, _, err := Encode(buf.Bytes(), Options{}); err != nil {
		t.Fatalf("Encode png: %v", err)
	}
}

func TestEncodeRejectsGarbage(t *testing.T) {
	if _, _, _, err := Encode([]byte("not an image at all"), Options{}); err == nil {
		t.Fatal("want an error for non-image bytes")
	}
}

// exifAPP1 builds a minimal Exif APP1 segment carrying only the Orientation tag (big-endian TIFF).
func exifAPP1(orientation uint16) []byte {
	tiff := []byte{
		'M', 'M', 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08, // header, IFD0 at offset 8
		0x00, 0x01, // one entry
		0x01, 0x12, // tag Orientation
		0x00, 0x03, // type SHORT
		0x00, 0x00, 0x00, 0x01, // count 1
		0x00, byte(orientation), 0x00, 0x00, // value (first 2 bytes) + padding
		0x00, 0x00, 0x00, 0x00, // next IFD
	}
	payload := append([]byte("Exif\x00\x00"), tiff...)
	segLen := len(payload) + 2
	return append([]byte{0xFF, 0xE1, byte(segLen >> 8), byte(segLen)}, payload...)
}

func withExif(jpeg []byte, app1 []byte) []byte {
	out := make([]byte, 0, len(jpeg)+len(app1))
	out = append(out, jpeg[:2]...) // SOI
	out = append(out, app1...)
	out = append(out, jpeg[2:]...)
	return out
}

func TestJpegExifOrientation(t *testing.T) {
	base := encodeJPEG(t, gradient(40, 80))
	if got := jpegExifOrientation(base); got != 1 {
		t.Fatalf("no EXIF: got orientation %d, want 1", got)
	}
	for _, want := range []int{1, 2, 3, 4, 5, 6, 7, 8} {
		src := withExif(base, exifAPP1(uint16(want)))
		if got := jpegExifOrientation(src); got != want {
			t.Fatalf("orientation %d: got %d", want, got)
		}
	}
}

func TestEncodeAppliesExifOrientation(t *testing.T) {
	base := encodeJPEG(t, gradient(40, 80)) // tall 40x80
	// Orientation 6 (rotate 90° CW) and 8 (rotate 90° CCW) swap the axes: 40x80 -> 80x40.
	for _, o := range []uint16{6, 8} {
		out, w, h, err := Encode(withExif(base, exifAPP1(o)), Options{})
		if err != nil {
			t.Fatalf("orientation %d: Encode: %v", o, err)
		}
		if w != 80 || h != 40 {
			t.Fatalf("orientation %d: want 80x40, got %dx%d", o, w, h)
		}
		if len(out) == 0 {
			t.Fatalf("orientation %d: empty output", o)
		}
	}
	// Orientation 3 (rotate 180°) keeps the dimensions.
	_, w, h, err := Encode(withExif(base, exifAPP1(3)), Options{})
	if err != nil {
		t.Fatalf("orientation 3: Encode: %v", err)
	}
	if w != 40 || h != 80 {
		t.Fatalf("orientation 3: want 40x80, got %dx%d", w, h)
	}
}

func TestApplyOrientationRotatesPixels(t *testing.T) {
	// 2x1 image: left red, right blue. Rotate 90° CW -> 1x2 with red on top.
	src := image.NewRGBA(image.Rect(0, 0, 2, 1))
	src.Set(0, 0, color.RGBA{255, 0, 0, 255})
	src.Set(1, 0, color.RGBA{0, 0, 255, 255})
	dst := applyOrientation(src, 6)
	if b := dst.Bounds(); b.Dx() != 1 || b.Dy() != 2 {
		t.Fatalf("want 1x2, got %v", b)
	}
	r, _, _, _ := dst.At(0, 0).RGBA()
	if uint8(r>>8) != 255 { // top pixel came from the left (red)
		t.Fatalf("top pixel r=%d, want red", uint8(r>>8))
	}
}
