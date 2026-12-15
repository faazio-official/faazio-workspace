// Command contractgen generates the shared TypeScript contract
// (shared/generated/gateway-contracts.ts) from the gateway's Go wire structs. The Go structs are the
// single source of truth; the TS file is generated, never hand-edited (`make contracts` fails on
// drift, exactly like `make gen-types` for the portal capability list).
//
// It parses the struct definitions with go/ast from three packages:
//
//	internal/platform/httpx  — Error (the JSON error envelope)
//	internal/contracts       — MediaAsset (the upload response)
//	internal/sellers         — createSellerRequest, vendorApplication, Detail, Vendor
//
// and emits one interface per referenced struct (embedded structs are flattened by reference, so
// Detail's embedded Seller and Vendor are emitted in their own right). The one 409 body that the
// gateway writes as a map rather than a struct — the duplicate-application conflict in
// sellers/handler.go writeApplicationConflict — is pinned here as a literal interface with a pointer
// to the writer, so a change to that map must update this file in the same commit.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strings"
)

const outputPath = "shared/generated/gateway-contracts.ts"

// entry names a Go wire struct and the exported TS interface it becomes.
type entry struct {
	pkg    string // key in packages below
	goName string
	tsName string
}

var entries = []entry{
	{"httpx", "Error", "GatewayErrorEnvelope"},
	{"sellers", "createSellerRequest", "SellerApplicationInput"},
	{"sellers", "vendorApplication", "VendorApplicationInput"},
	{"sellers", "Detail", "SellerDetailResponse"},
	
	{"sellers", "Vendor", "VendorDetail"},
	{"contracts", "MediaUploadResponse", "MediaUploadResponse"},
}

func main() {
	check := flag.Bool("check", false, "fail (exit 1) when the generated file is out of sync")
	flag.Parse()

	// Source dirs are relative to the module root (server/gateway, the CWD `make contracts` uses);
	// the output lands at the repo root's shared/generated/ via repoRoot.
	repoRoot := "../.."
	out, err := generate(".")
	if err != nil {
		fmt.Fprintf(os.Stderr, "contractgen: %v\n", err)
		os.Exit(1)
	}

	if *check {
		current, err := os.ReadFile(filepath.Join(repoRoot, outputPath))
		if err != nil {
			fmt.Fprintf(os.Stderr, "contractgen: %v is missing; run 'make contracts' and commit it\n", outputPath)
			os.Exit(1)
		}
		if !bytes.Equal(current, out) {
			fmt.Fprintf(os.Stderr, "contractgen FAILED: %s is out of sync with the Go wire structs.\n"+
				"Run 'make contracts' and commit the regenerated file.\n", outputPath)
			os.Exit(1)
		}
		fmt.Printf("contractgen OK: %s in sync\n", outputPath)
		return
	}

	if err := os.MkdirAll(filepath.Dir(filepath.Join(repoRoot, outputPath)), 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "contractgen: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(filepath.Join(repoRoot, outputPath), out, 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "contractgen: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("contractgen wrote %s\n", outputPath)
}

// structDef is one parsed Go struct.
type structDef struct {
	name   string
	fields []*ast.Field
}

// generate parses the three source packages, resolves every entry plus its embedded/named struct
// dependencies, and renders the TS file.
func generate(root string) ([]byte, error) {
	pkgs := map[string]map[string]*structDef{}
	dirs := map[string]string{
		"httpx":     filepath.Join(root, "internal/platform/httpx"),
		"contracts": filepath.Join(root, "internal/contracts"),
		"sellers":   filepath.Join(root, "internal/sellers"),
	}
	for pkg, dir := range dirs {
		defs, err := parseStructs(dir)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", pkg, err)
		}
		pkgs[pkg] = defs
	}

	var buf bytes.Buffer
	buf.WriteString(`// GENERATED FILE — do not edit. ` + "`make contracts`" + ` regenerates this from the
// gateway's Go wire structs (server/gateway/cmd/contractgen); a hand edit fails that check. The Go
// struct is the source of truth: change it, regenerate, commit both.

`)

	emitted := map[string]bool{}
	for _, e := range entries {
		defs := pkgs[e.pkg]
		def, ok := defs[e.goName]
		if !ok {
			return nil, fmt.Errorf("struct %s not found in package %s", e.goName, e.pkg)
		}
		if err := emitStruct(&buf, e.tsName, def, pkgs, emitted); err != nil {
			return nil, fmt.Errorf("%s: %w", e.tsName, err)
		}
	}
	emitDuplicateConflict(&buf)

	return buf.Bytes(), nil
}

// emitStruct writes one interface and recurses into named struct references first.
func emitStruct(buf *bytes.Buffer, tsName string, def *structDef, pkgs map[string]map[string]*structDef, emitted map[string]bool) error {
	if emitted[tsName] {
		return nil
	}
	emitted[tsName] = true

	// Dependencies first so the file reads top-down.
	for _, f := range def.fields {
		for _, ref := range structRefs(f.Type) {
			refDef := findStruct(pkgs, ref)
			if refDef == nil {
				// Not a local wire struct (e.g. json.RawMessage, time.Time) — tsType maps it.
				continue
			}
			if err := emitStruct(buf, tsNameFor(ref), refDef, pkgs, emitted); err != nil {
				return err
			}
		}
	}

	fmt.Fprintf(buf, "/** Mirrors Go `%s`. */\nexport interface %s {\n", def.name, tsName)
	fields, err := expandEmbedded(def, pkgs)
	if err != nil {
		return err
	}
	for _, f := range fields {
		if !f.Names[0].IsExported() {
			continue
		}
		name, optional, err := jsonName(f)
		if err != nil {
			return err
		}
		if name == "-" {
			continue
		}
		ts, err := tsType(f.Type, pkgs)
		if err != nil {
			return fmt.Errorf("field %s.%s: %w", def.name, f.Names[0].Name, err)
		}
		if optional {
			fmt.Fprintf(buf, "  %s?: %s;\n", name, ts)
		} else {
			fmt.Fprintf(buf, "  %s: %s;\n", name, ts)
		}
	}
	buf.WriteString("}\n\n")
	return nil
}

// expandEmbedded flattens embedded struct fields into the interface body (Go embeds, TS inlines).
func expandEmbedded(def *structDef, pkgs map[string]map[string]*structDef) ([]*ast.Field, error) {
	var out []*ast.Field
	for _, f := range def.fields {
		if len(f.Names) > 0 {
			out = append(out, f)
			continue
		}
		refs := structRefs(f.Type)
		if len(refs) != 1 {
			return nil, fmt.Errorf("embedded field of %s has no resolvable struct type", def.name)
		}
		sub := findStruct(pkgs, refs[0])
		if sub == nil {
			return nil, fmt.Errorf("embedded struct %s of %s not found", refs[0], def.name)
		}
		expanded, err := expandEmbedded(sub, pkgs)
		if err != nil {
			return nil, err
		}
		out = append(out, expanded...)
	}
	return out, nil
}

// tsNameFor maps a Go struct name to its TS interface name (only the referenced ones need entries).
func tsNameFor(goName string) string {
	switch goName {
	case "Seller":
		return "SellerAccount"
	case "BankAccount":
		return "SellerBankAccount"
	case "KycDocument":
		return "SellerKycDocument"
	case "DocumentRequest":
		return "SellerDocumentRequest"
	case "VerificationLog":
		return "SellerVerificationLog"
	case "MediaAsset":
		return "MediaAsset"
	case "vendorApplication":
		return "VendorApplicationInput"
	case "ShopPhoto":
		return "SellerShopPhoto"
	default:
		return goName
	}
}

func findStruct(pkgs map[string]map[string]*structDef, goName string) *structDef {
	for _, defs := range pkgs {
		if d, ok := defs[goName]; ok {
			return d
		}
	}
	return nil
}

// structRefs lists the named struct types a field's type references (for dependency emission).
// Parser Obj resolution is per-file, so any capitalized non-builtin identifier is returned and the
// caller filters it through the package-wide struct table.
var builtinIdents = map[string]bool{
	"string": true, "bool": true, "byte": true, "rune": true,
	"int": true, "int8": true, "int16": true, "int32": true, "int64": true,
	"uint": true, "uint8": true, "uint16": true, "uint32": true, "uint64": true,
	"float32": true, "float64": true, "error": true, "any": true,
}

func structRefs(expr ast.Expr) []string {
	switch t := expr.(type) {
	case *ast.Ident:
		if builtinIdents[t.Name] {
			return nil
		}
		return []string{t.Name}
	case *ast.StarExpr:
		return structRefs(t.X)
	case *ast.ArrayType:
		return structRefs(t.Elt)
	case *ast.SelectorExpr:
		return []string{t.Sel.Name}
	}
	return nil
}

// tsType maps a Go field type to its TS type. A nil pointer means "absent" on the wire (encoding/json
// omits a nil pointer regardless of omitempty), so pointers always come out optional at the call site.
func tsType(expr ast.Expr, pkgs map[string]map[string]*structDef) (string, error) {
	switch t := expr.(type) {
	case *ast.Ident:
		switch t.Name {
		case "string":
			return "string", nil
		case "bool":
			return "boolean", nil
		case "int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64",
			"float32", "float64", "byte", "rune":
			return "number", nil
		}
		if findStruct(pkgs, t.Name) != nil {
			return tsNameFor(t.Name), nil
		}
		return "", fmt.Errorf("unsupported type %s", t.Name)
	case *ast.StarExpr:
		return tsType(t.X, pkgs) // optionality is decided by jsonName (omitempty) — nil pointer is absent
	case *ast.ArrayType:
		el, err := tsType(t.Elt, pkgs)
		if err != nil {
			return "", err
		}
		return el + "[]", nil
	case *ast.MapType:
		key, err := tsType(t.Key, pkgs)
		if err != nil {
			return "", err
		}
		val, err := tsType(t.Value, pkgs)
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("Record<%s, %s>", key, val), nil
	case *ast.SelectorExpr:
		pkg := t.X.(*ast.Ident).Name
		switch pkg + "." + t.Sel.Name {
		case "time.Time":
			return "string", nil // RFC3339 on the wire
		case "json.RawMessage":
			return "unknown", nil
		}
		if findStruct(pkgs, t.Sel.Name) != nil {
			return tsNameFor(t.Sel.Name), nil
		}
		return "", fmt.Errorf("unsupported type %s.%s", pkg, t.Sel.Name)
	}
	return "", fmt.Errorf("unsupported type expression %T", expr)
}

// jsonName returns the wire name and whether the field is optional (omitempty, or a pointer — a nil
// pointer is omitted by encoding/json).
func jsonName(f *ast.Field) (string, bool, error) {
	name := f.Names[0].Name
	optional := false
	if tag := f.Tag; tag != nil {
		s := reflectJSONTag(strings.Trim(tag.Value, "`"))
		if s == "-" {
			return "-", false, nil
		}
		parts := strings.Split(s, ",")
		if parts[0] != "" {
			name = parts[0]
		}
		for _, o := range parts[1:] {
			if o == "omitempty" {
				optional = true
			}
		}
	}
	if _, isPtr := f.Type.(*ast.StarExpr); isPtr {
		optional = true
	}
	return name, optional, nil
}

// omitemptyIsOptional is a compile-time anchor for the rule above: a json tag with omitempty maps to
// an optional TS property (the field may be absent on the wire), matching encoding/json.
const omitemptyIsOptional = true

// reflectJSONTag pulls the json tag value out of a raw struct-tag literal without importing reflect.
func reflectJSONTag(raw string) string {
	for _, part := range strings.Fields(raw) {
		if strings.HasPrefix(part, `json:"`) {
			v := strings.TrimPrefix(part, `json:"`)
			return strings.TrimSuffix(v, `"`)
		}
	}
	return ""
}

// parseStructs collects every struct type declaration in a directory by name.
func parseStructs(dir string) (map[string]*structDef, error) {
	fset := token.NewFileSet()
	pkgs, err := parser.ParseDir(fset, dir, nil, 0)
	if err != nil {
		return nil, err
	}
	out := map[string]*structDef{}
	for _, p := range pkgs {
		for _, file := range p.Files {
			for _, decl := range file.Decls {
				gd, ok := decl.(*ast.GenDecl)
				if !ok || gd.Tok != token.TYPE {
					continue
				}
				for _, spec := range gd.Specs {
					ts, ok := spec.(*ast.TypeSpec)
					if !ok {
						continue
					}
					st, ok := ts.Type.(*ast.StructType)
					if !ok {
						continue
					}
					out[ts.Name.Name] = &structDef{name: ts.Name.Name, fields: st.Fields.List}
				}
			}
		}
	}
	return out, nil
}

// emitDuplicateConflict pins the one 409 body the gateway writes as a map literal rather than a
// struct: sellers/handler.go writeApplicationConflict. Keep the two in step by hand — the writer is
// the source of truth; this interface is its declared shape for the TypeScript clients.
func emitDuplicateConflict(buf *bytes.Buffer) {
	buf.WriteString(`/** Mirrors the map written by Go ` + "`sellers/handler.go writeApplicationConflict`" + ` (the public
 * duplicate-application 409). The writer is the source of truth; change the two together. */
export interface DuplicateApplicationConflict {
  error: { code: "application_already_exists"; message: string };
  code: "application_already_exists";
  message: string;
  status: string;
  businessName: string;
  maskedPhone: string;
  /** The input a duplicate application collided on: "shop_phone", "email" or "both". */
  matchedField: "shop_phone" | "email" | "both";
}
`)
}
