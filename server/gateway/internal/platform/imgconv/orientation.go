package imgconv

import (
	"encoding/binary"
	"image"
	"image/color"
)

// This file applies a JPEG's EXIF Orientation tag to its decoded pixels before the AVIF re-encode.
//
// image/jpeg returns the raw sensor pixels and ignores EXIF, so a portrait capture from a phone that
// records rotation in EXIF (common on iPhone and many Android bodies) decodes as a sideways landscape
// image. Because imgconv re-encodes only the pixels and deliberately drops all metadata, that
// orientation would otherwise be lost forever and the stored image would be rotated 90°. Reading the
// single Orientation tag and applying it here keeps the stored AVIF upright while still never touching
// GPS or any other EXIF field (only the eight transforms are used; no metadata is carried through).

// TIFF field types (TIFF 6.0 §2) that can hold a count-1 Orientation inline. Orientation is specced
// as SHORT; some writers store it as LONG instead.
const (
	tiffTypeShort = 3
	tiffTypeLong  = 4
)

// jpegExifOrientation returns the EXIF Orientation (1–8) of a JPEG, or 1 when absent/unsupported.
func jpegExifOrientation(src []byte) int {
	// SOI.
	if len(src) < 4 || src[0] != 0xFF || src[1] != 0xD8 {
		return 1
	}
	i := 2
	for i+4 <= len(src) {
		if src[i] != 0xFF {
			return 1
		}
		marker := src[i+1]
		// Standalone markers carry no length.
		if marker == 0xD8 || marker == 0xD9 || (marker >= 0xD0 && marker <= 0xD7) {
			i += 2
			continue
		}
		// Start of scan: metadata is always ahead of the entropy-coded data.
		if marker == 0xDA {
			return 1
		}
		segLen := int(src[i+2])<<8 | int(src[i+3])
		if segLen < 2 || i+2+segLen > len(src) {
			return 1
		}
		if marker == 0xE1 && segLen >= 8 {
			payload := src[i+4 : i+2+segLen]
			if len(payload) >= 6 && string(payload[:6]) == "Exif\x00\x00" {
				if o := tiffOrientation(payload[6:]); o != 0 {
					return o
				}
			}
		}
		i += 2 + segLen
	}
	return 1
}

// tiffOrientation reads Orientation (tag 0x0112) from a TIFF/EXIF block.
func tiffOrientation(t []byte) int {
	if len(t) < 8 {
		return 0
	}
	var order binary.ByteOrder
	switch string(t[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 0
	}
	if order.Uint16(t[2:4]) != 42 {
		return 0
	}
	ifdOff := int(order.Uint32(t[4:8]))
	if ifdOff < 8 || ifdOff+2 > len(t) {
		return 0
	}
	count := int(order.Uint16(t[ifdOff : ifdOff+2]))
	base := ifdOff + 2
	for e := 0; e < count; e++ {
		off := base + e*12
		if off+12 > len(t) {
			break
		}
		if order.Uint16(t[off:off+2]) != 0x0112 {
			continue
		}
		// A count-1 value sits inline in the 4 value bytes, so it can be read without following an
		// offset. The tag is specced as a SHORT, but some writers store it as a LONG; any other type
		// or a count above one would need an offset we do not follow, so it is ignored.
		if order.Uint32(t[off+4:off+8]) != 1 {
			return 0
		}
		var v int
		switch order.Uint16(t[off+2 : off+4]) {
		case tiffTypeShort:
			v = int(order.Uint16(t[off+8 : off+10]))
		case tiffTypeLong:
			v = int(order.Uint32(t[off+8 : off+12]))
		default:
			return 0
		}
		if v >= 1 && v <= 8 {
			return v
		}
		return 0
	}
	return 0
}

// applyOrientation returns img rotated/flipped per the EXIF orientation (2–8). Orientation 1 (or any
// unknown value) returns the image unchanged.
func applyOrientation(img image.Image, orientation int) image.Image {
	if orientation <= 1 || orientation > 8 {
		return img
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	dw, dh := w, h
	if orientation >= 5 {
		dw, dh = h, w // the four orientations that swap the axes
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for sy := 0; sy < h; sy++ {
		for sx := 0; sx < w; sx++ {
			var dx, dy int
			switch orientation {
			case 2: // flip horizontal
				dx, dy = w-1-sx, sy
			case 3: // rotate 180
				dx, dy = w-1-sx, h-1-sy
			case 4: // flip vertical
				dx, dy = sx, h-1-sy
			case 5: // transpose
				dx, dy = sy, sx
			case 6: // rotate 90° clockwise
				dx, dy = h-1-sy, sx
			case 7: // transverse
				dx, dy = h-1-sy, w-1-sx
			case 8: // rotate 90° counter-clockwise
				dx, dy = sy, w-1-sx
			}
			r, g, bl, a := img.At(b.Min.X+sx, b.Min.Y+sy).RGBA()
			dst.SetRGBA(dx, dy, color.RGBA{uint8(r >> 8), uint8(g >> 8), uint8(bl >> 8), uint8(a >> 8)})
		}
	}
	return dst
}
