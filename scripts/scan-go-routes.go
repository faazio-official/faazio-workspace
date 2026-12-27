// Deterministic Go AST extractor for the delivery binding harness.
// Emits routes, authz capability map, dbcheck probes and test findings as JSON.
//
// Usage:
//
//	go run scripts/scan-go-routes.go \
//	  --route server/gateway/internal/delivery --route server/gateway/internal/geo \
//	  --authz server/gateway/internal/platform/authz/authz.go \
//	  --dbcheck server/gateway/cmd/dbcheck/main.go \
//	  --test server/gateway/internal/delivery
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

type routeDecl struct {
	Method string `json:"method"`
	Path   string `json:"path"`
	Route  string `json:"route"`
	File   string `json:"file"`
	Line   int    `json:"line"`
}

type authzEntry struct {
	Capabilities []string `json:"capabilities"`
	Either       bool     `json:"either"`
}

type probe struct {
	Name string `json:"name"`
	SQL  string `json:"sql"`
	Want string `json:"want"`
	File string `json:"file"`
	Line int    `json:"line"`
}

type skipFinding struct {
	File   string `json:"file"`
	Line   int    `json:"line"`
	Kind   string `json:"kind"`
	Detail string `json:"detail"`
}

type sqlRef struct {
	File  string `json:"file"`
	Line  int    `json:"line"`
	Op    string `json:"op"`
	Table string `json:"table"`
}

type polylineCall struct {
	File string `json:"file"`
	Line int    `json:"line"`
	Arg  string `json:"arg"`
}

type testCall struct {
	File           string `json:"file"`
	Line           int    `json:"line"`
	Method         string `json:"method"`
	Path           string `json:"path"`
	Role           string `json:"role"`
	ExpectedStatus int    `json:"expectedStatus"`
	Denied         bool   `json:"denied"`
}

var statusCodes = map[string]int{
	"StatusOK": 200, "StatusCreated": 201, "StatusAccepted": 202, "StatusNoContent": 204,
	"StatusBadRequest": 400, "StatusUnauthorized": 401, "StatusForbidden": 403,
	"StatusNotFound": 404, "StatusConflict": 409, "StatusUnprocessableEntity": 422,
	"StatusTooManyRequests": 429, "StatusInternalServerError": 500,
}

type output struct {
	Authz         map[string]authzEntry `json:"authz"`
	Probes        []probe               `json:"probes"`
	Routes        []routeDecl           `json:"routes"`
	Skips         []skipFinding         `json:"skips"`
	SQLRefs       []sqlRef              `json:"sqlRefs"`
	Swallows      []skipFinding         `json:"swallows"`
	Calls         []testCall            `json:"testCalls"`
	PolylineCalls []polylineCall        `json:"polylineCalls"`
}

func nonNil[T any](xs []T) []T {
	if xs == nil {
		return []T{}
	}
	return xs
}

type multiFlag []string

func (m *multiFlag) String() string     { return strings.Join(*m, ",") }
func (m *multiFlag) Set(v string) error { *m = append(*m, v); return nil }

var routeMethods = map[string]string{
	"Get": "GET", "Post": "POST", "Put": "PUT", "Patch": "PATCH",
	"Delete": "DELETE", "Head": "HEAD", "Options": "OPTIONS",
}

var sqlTableRef = regexp.MustCompile(`(?i)\b(from|into|update|join)\s+([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)`)

func absDir(root, dir string) string {
	if filepath.IsAbs(dir) {
		return dir
	}
	return filepath.Join(root, dir)
}

func rel(root, path string) string {
	r, err := filepath.Rel(root, path)
	if err != nil {
		return filepath.ToSlash(path)
	}
	return filepath.ToSlash(r)
}

func strLit(e ast.Expr) (string, bool) {
	lit, ok := e.(*ast.BasicLit)
	if !ok || lit.Kind != token.STRING {
		return "", false
	}
	s, err := strconv.Unquote(lit.Value)
	if err != nil {
		return "", false
	}
	return s, true
}

func calleeName(call *ast.CallExpr) string {
	switch f := call.Fun.(type) {
	case *ast.Ident:
		return f.Name
	case *ast.SelectorExpr:
		return f.Sel.Name
	}
	return ""
}

func walkGoFile(fset *token.FileSet, path, root string, fn func(file *ast.File, relPath string)) error {
	file, err := parser.ParseFile(fset, path, nil, 0)
	if err != nil {
		return err
	}
	fn(file, rel(root, path))
	return nil
}

func collectRoutes(fset *token.FileSet, root string, dirs []string) ([]routeDecl, error) {
	var out []routeDecl
	for _, rawDir := range dirs {
		dir := absDir(root, rawDir)
		err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return nil
			}
			return walkGoFile(fset, path, root, func(file *ast.File, relPath string) {
				ast.Inspect(file, func(n ast.Node) bool {
					call, ok := n.(*ast.CallExpr)
					if !ok {
						return true
					}
					sel, ok := call.Fun.(*ast.SelectorExpr)
					if !ok {
						return true
					}
					method, ok := routeMethods[sel.Sel.Name]
					if !ok || len(call.Args) == 0 {
						return true
					}
					p, ok := strLit(call.Args[0])
					if !ok || !strings.HasPrefix(p, "/") {
						return true
					}
					pos := fset.Position(call.Pos())
					out = append(out, routeDecl{
						Method: method,
						Path:   p,
						Route:  method + " " + p,
						File:   relPath,
						Line:   pos.Line,
					})
					return true
				})
			})
		})
		if err != nil {
			return nil, err
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Route != out[j].Route {
			return out[i].Route < out[j].Route
		}
		if out[i].File != out[j].File {
			return out[i].File < out[j].File
		}
		return out[i].Line < out[j].Line
	})
	return out, nil
}

func collectPolylineCalls(fset *token.FileSet, root string, dirs []string) ([]polylineCall, error) {
	var out []polylineCall
	for _, rawDir := range dirs {
		dir := absDir(root, rawDir)
		err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			src, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			file, err := parser.ParseFile(fset, path, src, 0)
			if err != nil {
				return err
			}
			relPath := rel(root, path)
			ast.Inspect(file, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok || calleeName(call) != "EncodePolyline" || len(call.Args) == 0 {
					return true
				}
				start := fset.Position(call.Args[0].Pos()).Offset
				end := fset.Position(call.Args[0].End()).Offset
				if start < 0 || end > len(src) || start > end {
					return true
				}
				out = append(out, polylineCall{
					File: relPath, Line: fset.Position(call.Pos()).Line,
					Arg: strings.TrimSpace(string(src[start:end])),
				})
				return true
			})
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].File != out[j].File {
			return out[i].File < out[j].File
		}
		return out[i].Line < out[j].Line
	})
	return out, nil
}

func collectAuthz(fset *token.FileSet, root, path string) (map[string]authzEntry, error) {
	out := map[string]authzEntry{}
	if path == "" {
		return out, nil
	}
	return out, walkGoFile(fset, path, root, func(file *ast.File, _ string) {
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || calleeName(call) != "add" || len(call.Args) < 2 {
				return true
			}
			var caps []string
			either := false
			switch a := call.Args[0].(type) {
			case *ast.BasicLit:
				if s, ok := strLit(a); ok {
					caps = []string{s}
				}
			case *ast.CompositeLit:
				either = true
				for _, elt := range a.Elts {
					if s, ok := strLit(elt); ok {
						caps = append(caps, s)
					}
				}
			}
			if len(caps) == 0 {
				return true
			}
			sort.Strings(caps)
			for _, arg := range call.Args[1:] {
				key, ok := strLit(arg)
				if !ok || !strings.Contains(key, " ") {
					continue
				}
				prev, exists := out[key]
				if exists && prev.Either {
					continue
				}
				out[key] = authzEntry{Capabilities: caps, Either: either}
			}
			return true
		})
	})
}

func collectProbes(fset *token.FileSet, root, path string) ([]probe, error) {
	var out []probe
	if path == "" {
		return out, nil
	}
	return out, walkGoFile(fset, path, root, func(file *ast.File, relPath string) {
		ast.Inspect(file, func(n ast.Node) bool {
			cl, ok := n.(*ast.CompositeLit)
			if !ok || len(cl.Elts) != 3 {
				return true
			}
			var vals [3]string
			for i, elt := range cl.Elts {
				s, ok := strLit(elt)
				if !ok {
					return true
				}
				vals[i] = s
			}
			out = append(out, probe{
				Name: vals[0], SQL: vals[1], Want: vals[2],
				File: relPath, Line: fset.Position(cl.Pos()).Line,
			})
			return true
		})
	})
}

func collectTestFindings(fset *token.FileSet, root string, dirs []string) ([]skipFinding, []skipFinding, []sqlRef, []testCall, error) {
	var skips, swallows []skipFinding
	var refs []sqlRef
	var calls []testCall
	for _, rawDir := range dirs {
		dir := absDir(root, rawDir)
		err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() || !strings.HasSuffix(path, "_test.go") {
				return nil
			}
			return walkGoFile(fset, path, root, func(file *ast.File, relPath string) {
				var localCalls []testCall
				type check struct {
					line   int
					status int
				}
				var checks []check
				ast.Inspect(file, func(n ast.Node) bool {
					switch node := n.(type) {
					case *ast.SelectorExpr:
						if node.Sel.Name == "Skip" || node.Sel.Name == "Skipf" || node.Sel.Name == "SkipNow" {
							if id, ok := node.X.(*ast.Ident); ok && id.Name == "t" {
								skips = append(skips, skipFinding{
									File: relPath, Line: fset.Position(node.Pos()).Line,
									Kind: "go_t_skip", Detail: "t." + node.Sel.Name,
								})
							}
						}
					case *ast.CallExpr:
						name := calleeName(node)
						if name == "e2eReq" || name == "e2eDo" || name == "e2eRequest" {
							if len(node.Args) >= 6 {
								method, mok := strLit(node.Args[2])
								role, rok := strLit(node.Args[5])
								pathArg := stringExpr(node.Args[3])
								if mok && rok && pathArg != "" {
									localCalls = append(localCalls, testCall{
										File: relPath, Line: fset.Position(node.Pos()).Line,
										Method: method, Path: pathArg, Role: role,
									})
								}
							}
						}
					case *ast.IfStmt:
						checkSwallowedBranch(node, fset, relPath, &swallows)
						if cond, ok := node.Cond.(*ast.BinaryExpr); ok && cond.Op == token.NEQ {
							if left, ok := cond.X.(*ast.Ident); ok && (left.Name == "code" || left.Name == "status") {
								if sel, ok := cond.Y.(*ast.SelectorExpr); ok {
									if sc, ok := statusCodes[sel.Sel.Name]; ok {
										checks = append(checks, check{line: fset.Position(node.Pos()).Line, status: sc})
									}
								}
							}
						}
					case *ast.AssignStmt:
						checkIgnoredSQLAssign(node, fset, relPath, &swallows)
					case *ast.BasicLit:
						if node.Kind == token.STRING {
							if s, ok := strLit(node); ok {
								for _, m := range sqlTableRef.FindAllStringSubmatch(s, -1) {
									refs = append(refs, sqlRef{
										File: relPath, Line: fset.Position(node.Pos()).Line,
										Op: strings.ToLower(m[1]), Table: strings.ToLower(m[2]),
									})
								}
							}
						}
					}
					return true
				})
				for i := range localCalls {
					best := 0
					for _, c := range checks {
						if c.line > localCalls[i].Line && c.line-localCalls[i].Line <= 8 {
							if best == 0 || c.line < best {
								best = c.line
							}
						}
					}
					for _, c := range checks {
						if c.line == best {
							localCalls[i].ExpectedStatus = c.status
							localCalls[i].Denied = c.status == 401 || c.status == 403
						}
					}
				}
				calls = append(calls, localCalls...)
			})
		})
		if err != nil {
			return nil, nil, nil, nil, err
		}
	}
	sortFindings := func(xs []skipFinding) {
		sort.Slice(xs, func(i, j int) bool {
			if xs[i].File != xs[j].File {
				return xs[i].File < xs[j].File
			}
			return xs[i].Line < xs[j].Line
		})
	}
	sortFindings(skips)
	sortFindings(swallows)
	sort.Slice(refs, func(i, j int) bool {
		if refs[i].File != refs[j].File {
			return refs[i].File < refs[j].File
		}
		if refs[i].Line != refs[j].Line {
			return refs[i].Line < refs[j].Line
		}
		return refs[i].Table < refs[j].Table
	})
	sort.Slice(calls, func(i, j int) bool {
		if calls[i].File != calls[j].File {
			return calls[i].File < calls[j].File
		}
		return calls[i].Line < calls[j].Line
	})
	return skips, swallows, refs, calls, nil
}

// stringExpr flattens a string literal and any `+` concatenation, marking dynamic parts as {param}.
func stringExpr(e ast.Expr) string {
	switch x := e.(type) {
	case *ast.BasicLit:
		if s, ok := strLit(x); ok {
			return s
		}
	case *ast.BinaryExpr:
		if x.Op == token.ADD {
			return stringExpr(x.X) + stringExpr(x.Y)
		}
	case *ast.ParenExpr:
		return stringExpr(x.X)
	}
	return "{param}"
}

func blockFails(tests bool, stmts []ast.Stmt) (fails bool, logs bool, detail string) {
	for _, st := range stmts {
		ast.Inspect(st, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			name := calleeName(call)
			switch name {
			case "Fatal", "Fatalf", "Fatalln", "Error", "Errorf", "Errorln", "Fail", "FailNow", "Panic", "Panicf":
				fails = true
			case "Log", "Logf", "Logln":
				logs = true
				for _, a := range call.Args {
					if s, ok := strLit(a); ok {
						detail += s + " "
					}
				}
			}
			return true
		})
		switch st.(type) {
		case *ast.ReturnStmt:
			// return with no values in a helper, or return err, both surface the error upward.
			fails = true
		}
	}
	return fails, logs, strings.TrimSpace(detail)
}

func checkSwallowedBranch(ifStmt *ast.IfStmt, fset *token.FileSet, relPath string, out *[]skipFinding) {
	cond, ok := ifStmt.Cond.(*ast.BinaryExpr)
	if !ok || cond.Op != token.NEQ {
		return
	}
	id, ok := cond.X.(*ast.Ident)
	if !ok || id.Name != "err" {
		return
	}
	if rhs, ok := cond.Y.(*ast.Ident); !ok || rhs.Name != "nil" {
		return
	}
	fails, logs, detail := blockFails(true, ifStmt.Body.List)
	if fails {
		return
	}
	kind := "swallowed_err"
	if logs {
		kind = "swallowed_sql_err_log_only"
	}
	*out = append(*out, skipFinding{
		File: relPath, Line: fset.Position(ifStmt.Pos()).Line,
		Kind: kind, Detail: detail,
	})
}

var sqlCallName = regexp.MustCompile(`(?i)(query|exec|queryrow|scan|select|insert|update|delete)`)

func checkIgnoredSQLAssign(assign *ast.AssignStmt, fset *token.FileSet, relPath string, out *[]skipFinding) {
	if len(assign.Lhs) != len(assign.Rhs) {
		return
	}
	for i, lhs := range assign.Lhs {
		id, ok := lhs.(*ast.Ident)
		if !ok || id.Name != "_" {
			continue
		}
		call, ok := assign.Rhs[i].(*ast.CallExpr)
		if !ok {
			continue
		}
		name := calleeName(call)
		if !sqlCallName.MatchString(name) {
			continue
		}
		detail := name
		for _, a := range call.Args {
			if s, ok := strLit(a); ok && len(s) < 200 {
				detail += " " + s
			}
		}
		*out = append(*out, skipFinding{
			File: relPath, Line: fset.Position(assign.Pos()).Line,
			Kind: "ignored_sql_err", Detail: strings.TrimSpace(detail),
		})
	}
}

func main() {
	var routeDirs, testDirs multiFlag
	authzPath := flag.String("authz", "", "authz.go path")
	dbcheckPath := flag.String("dbcheck", "", "dbcheck main.go path")
	root := flag.String("root", ".", "repository root")
	flag.Var(&routeDirs, "route", "directory scanned for non-test route registrations (repeatable)")
	flag.Var(&testDirs, "test", "directory scanned for *_test.go findings (repeatable)")
	flag.Parse()

	absRoot, err := filepath.Abs(*root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fset := token.NewFileSet()

	routes, err := collectRoutes(fset, absRoot, routeDirs)
	if err != nil {
		fmt.Fprintln(os.Stderr, "routes:", err)
		os.Exit(1)
	}
	authz, err := collectAuthz(fset, absRoot, *authzPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "authz:", err)
		os.Exit(1)
	}
	probes, err := collectProbes(fset, absRoot, *dbcheckPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "dbcheck:", err)
		os.Exit(1)
	}
	skips, swallows, refs, calls, err := collectTestFindings(fset, absRoot, testDirs)
	if err != nil {
		fmt.Fprintln(os.Stderr, "tests:", err)
		os.Exit(1)
	}
	polylines, err := collectPolylineCalls(fset, absRoot, routeDirs)
	if err != nil {
		fmt.Fprintln(os.Stderr, "polylines:", err)
		os.Exit(1)
	}

	out := output{
		Authz:         authz,
		Probes:        nonNil(probes),
		Routes:        nonNil(routes),
		Skips:         nonNil(skips),
		SQLRefs:       nonNil(refs),
		Swallows:      nonNil(swallows),
		Calls:         nonNil(calls),
		PolylineCalls: nonNil(polylines),
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(out); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
