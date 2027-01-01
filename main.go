// CodeWerk: liefert die Web-App auf http://localhost:8790 aus und gibt ihr
// Zugriff auf Dateien, Suche, Git und Terminal dieses Rechners.
package main

import (
	"bytes"
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"
)

//go:embed all:docs
var embedded embed.FS

type M = map[string]any

var (
	host        string
	previewBase string
	previewTok  string
	rootMu      sync.RWMutex
	root        string
)

func slash(p string) string { return filepath.ToSlash(p) }

func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, err error) {
	code := 500
	if errors.Is(err, fs.ErrNotExist) {
		code = 404
	} else if errors.Is(err, fs.ErrExist) {
		code = 409
	} else if errors.Is(err, fs.ErrPermission) {
		code = 403
	}
	http.Error(w, err.Error(), code)
}

// Nur die eigene Seite darf die Schnittstelle benutzen: fester Host (gegen
// DNS-Rebinding) und eigener Header (fremde Seiten scheitern am CORS-Preflight).
func guard(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host || r.Header.Get("X-CodeWerk") != "1" {
			http.Error(w, "forbidden", 403)
			return
		}
		h(w, r)
	}
}

type entry struct {
	Name string `json:"name"`
	Dir  bool   `json:"dir"`
}

var skipDirs = map[string]bool{"node_modules": true, ".git": true, ".svn": true, ".hg": true, "__pycache__": true}

func list(dir string) ([]entry, error) {
	es, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	out := []entry{}
	for _, e := range es {
		d := e.IsDir()
		if e.Type()&fs.ModeSymlink != 0 {
			if st, err := os.Stat(filepath.Join(dir, e.Name())); err == nil {
				d = st.IsDir()
			}
		}
		out = append(out, entry{e.Name(), d})
	}
	return out, nil
}

func stamp(p string) string {
	st, err := os.Stat(p)
	if err != nil {
		return ""
	}
	return strconv.FormatInt(st.ModTime().UnixNano(), 10)
}

func apiFs(w http.ResponseWriter, r *http.Request) {
	var q struct{ Op, Path, To string }
	if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	var err error
	switch q.Op {
	case "info":
		home, _ := os.UserHomeDir()
		_, gitErr := exec.LookPath("git")
		reply(w, M{"codewerk": true, "os": runtime.GOOS, "home": slash(home), "git": gitErr == nil, "preview": previewBase})
		return
	case "root":
		st, e := os.Stat(q.Path)
		if e != nil || !st.IsDir() {
			http.Error(w, "Ordner nicht gefunden: "+q.Path, 404)
			return
		}
		abs, _ := filepath.Abs(q.Path)
		rootMu.Lock()
		root = abs
		rootMu.Unlock()
		reply(w, M{"path": slash(abs)})
		return
	case "drives":
		out := []string{}
		if runtime.GOOS == "windows" {
			for c := 'A'; c <= 'Z'; c++ {
				if _, e := os.Stat(string(c) + ":/"); e == nil {
					out = append(out, string(c)+":/")
				}
			}
		} else {
			out = append(out, "/")
		}
		reply(w, out)
		return
	case "list":
		es, e := list(q.Path)
		if e != nil {
			fail(w, e)
			return
		}
		reply(w, es)
		return
	case "stat":
		reply(w, M{"mtime": stamp(q.Path)})
		return
	case "files":
		out := []string{}
		filepath.WalkDir(q.Path, func(p string, d fs.DirEntry, e error) error {
			if e != nil {
				return nil
			}
			if d.IsDir() {
				if p != q.Path && skipDirs[d.Name()] {
					return filepath.SkipDir
				}
				return nil
			}
			out = append(out, slash(p))
			if len(out) >= 30000 {
				return filepath.SkipAll
			}
			return nil
		})
		reply(w, out)
		return
	case "mkdir":
		err = os.Mkdir(q.Path, 0o755)
	case "create":
		var f *os.File
		if f, err = os.OpenFile(q.Path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644); err == nil {
			f.Close()
		}
	case "rename":
		a, e1 := os.Stat(q.Path)
		b, e2 := os.Stat(q.To)
		if e1 == nil && e2 == nil && !os.SameFile(a, b) {
			err = fs.ErrExist
		} else {
			err = os.Rename(q.Path, q.To)
		}
	case "delete":
		c := filepath.Clean(q.Path)
		rootMu.RLock()
		cur := root
		rootMu.RUnlock()
		rel, e := filepath.Rel(cur, c)
		if cur == "" || e != nil || rel == "." || strings.HasPrefix(rel, "..") {
			http.Error(w, "Nur Dateien im geöffneten Ordner können gelöscht werden", 403)
			return
		}
		err = os.RemoveAll(c)
	default:
		http.Error(w, "unknown op", 400)
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	reply(w, M{"ok": true})
}

func apiFile(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	if r.Method == "PUT" {
		if m := r.URL.Query().Get("mtime"); m != "" && m != stamp(p) {
			http.Error(w, "changed", 412)
			return
		}
		b, err := io.ReadAll(r.Body)
		if err == nil {
			err = os.WriteFile(p, b, 0o644)
		}
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, M{"mtime": stamp(p)})
		return
	}
	st, err := os.Stat(p)
	if err != nil {
		fail(w, err)
		return
	}
	if st.Size() > 50<<20 {
		http.Error(w, "Datei ist größer als 50 MB", 413)
		return
	}
	mt := stamp(p)
	b, err := os.ReadFile(p)
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("X-Mtime", mt)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Write(b)
}

func apiSearch(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Path, Text        string
		Regex, Case, Word bool
	}
	json.NewDecoder(r.Body).Decode(&q)
	pat := q.Text
	if !q.Regex {
		pat = regexp.QuoteMeta(pat)
	}
	if q.Word {
		pat = `\b(?:` + pat + `)\b`
	}
	if !q.Case {
		pat = "(?i)" + pat
	}
	re, err := regexp.Compile(pat)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	type hit struct {
		Line int    `json:"line"`
		Col  int    `json:"col"`
		Len  int    `json:"len"`
		Text string `json:"text"`
	}
	type res struct {
		Path string `json:"path"`
		Hits []hit  `json:"hits"`
	}
	u16 := func(b []byte) int {
		n := 0
		for _, c := range string(b) {
			if c > 0xffff {
				n++
			}
			n++
		}
		return n
	}
	out, total := []res{}, 0
	filepath.WalkDir(q.Path, func(p string, d fs.DirEntry, e error) error {
		if e != nil || r.Context().Err() != nil {
			return nil
		}
		if d.IsDir() {
			if p != q.Path && skipDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if i, e := d.Info(); e != nil || i.Size() > 4<<20 || !i.Mode().IsRegular() {
			return nil
		}
		b, e := os.ReadFile(p)
		if e != nil || bytes.IndexByte(b, 0) >= 0 || !utf8.Valid(b) {
			return nil
		}
		b = bytes.TrimPrefix(b, []byte("\xef\xbb\xbf"))
		cur := res{Path: slash(p)}
		for n, l := range bytes.Split(b, []byte("\n")) {
			l = bytes.TrimSuffix(l, []byte("\r"))
			if len(l) > 20000 {
				continue
			}
			for _, m := range re.FindAllIndex(l, 50) {
				if m[0] == m[1] {
					continue
				}
				cur.Hits = append(cur.Hits, hit{n + 1, u16(l[:m[0]]) + 1, u16(l[m[0]:m[1]]), string(l)})
				total++
			}
		}
		if len(cur.Hits) > 0 {
			out = append(out, cur)
		}
		if total >= 5000 {
			return filepath.SkipAll
		}
		return nil
	})
	reply(w, M{"files": out, "total": total, "capped": total >= 5000})
}

func apiGit(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Cwd  string
		Args []string
	}
	json.NewDecoder(r.Body).Decode(&q)
	c := exec.CommandContext(r.Context(), "git", q.Args...)
	c.Dir = q.Cwd
	c.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C.UTF-8")
	hide(c)
	var so, se bytes.Buffer
	c.Stdout, c.Stderr = &so, &se
	err := c.Run()
	code := 0
	if err != nil {
		code = 1
		if se.Len() == 0 {
			se.WriteString(err.Error())
		}
	}
	reply(w, M{"code": code, "out": so.String(), "err": se.String()})
}

var up = websocket.Upgrader{CheckOrigin: func(r *http.Request) bool {
	return r.Host == host && r.Header.Get("Origin") == "http://"+host
}}

type term interface {
	io.ReadWriteCloser
	Resize(cols, rows int) error
}

func apiTerm(w http.ResponseWriter, r *http.Request) {
	c, err := up.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer c.Close()
	q := r.URL.Query()
	cols, _ := strconv.Atoi(q.Get("cols"))
	rows, _ := strconv.Atoi(q.Get("rows"))
	if cols < 2 {
		cols = 80
	}
	if rows < 2 {
		rows = 24
	}
	cwd := q.Get("cwd")
	if st, e := os.Stat(cwd); e != nil || !st.IsDir() {
		cwd, _ = os.UserHomeDir()
	}
	t, err := startTerm(q.Get("shell"), filepath.FromSlash(cwd), cols, rows)
	if err != nil {
		c.WriteMessage(websocket.BinaryMessage, []byte("Terminal konnte nicht gestartet werden: "+err.Error()+"\r\n"))
		return
	}
	var once sync.Once
	stop := func() { once.Do(func() { t.Close() }) }
	defer stop()
	go func() {
		buf := make([]byte, 32768)
		for {
			n, e := t.Read(buf)
			if n > 0 && c.WriteMessage(websocket.BinaryMessage, buf[:n]) != nil {
				break
			}
			if e != nil {
				break
			}
		}
		c.Close()
	}()
	for {
		k, b, e := c.ReadMessage()
		if e != nil {
			return
		}
		if k == websocket.TextMessage {
			var s struct{ Cols, Rows int }
			if json.Unmarshal(b, &s) == nil && s.Cols > 1 && s.Rows > 1 {
				t.Resize(s.Cols, s.Rows)
			}
		} else if _, e := t.Write(b); e != nil {
			return
		}
	}
}

// Vorschau läuft auf eigenem Port mit Zufallspfad, damit angezeigte Seiten
// keinen Zugriff auf die Schnittstelle oben haben.
func preview(w http.ResponseWriter, r *http.Request) {
	rest, ok := strings.CutPrefix(r.URL.Path, "/"+previewTok+"/")
	if !ok || !strings.HasPrefix(r.Host, "127.0.0.1:") {
		http.NotFound(w, r)
		return
	}
	rootMu.RLock()
	cur := root
	rootMu.RUnlock()
	if cur == "" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	r.URL.Path = "/" + rest
	http.FileServer(http.Dir(cur)).ServeHTTP(w, r)
}

func main() {
	port := flag.Int("port", 8790, "Port")
	noOpen := flag.Bool("no-open", false, "Browser nicht öffnen")
	flag.Parse()
	host = fmt.Sprintf("localhost:%d", *port)
	url := "http://" + host + "/"
	conf, _ := os.UserConfigDir()
	mark := filepath.Join(conf, "CodeWerk", "installed")
	open := func() {
		if !*noOpen {
			_, e := os.Stat(mark)
			openBrowser(url, e == nil)
		}
	}

	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil { // läuft schon: nur das Fenster öffnen
		open()
		return
	}
	b := make([]byte, 16)
	rand.Read(b)
	previewTok = hex.EncodeToString(b)
	if pl, e := net.Listen("tcp", "127.0.0.1:0"); e == nil {
		previewBase = fmt.Sprintf("http://%s/%s/", pl.Addr(), previewTok)
		go http.Serve(pl, http.HandlerFunc(preview))
	}

	mime.AddExtensionType(".js", "text/javascript")
	mime.AddExtensionType(".css", "text/css")
	mime.AddExtensionType(".ttf", "font/ttf")
	mime.AddExtensionType(".svg", "image/svg+xml")
	mime.AddExtensionType(".webmanifest", "application/manifest+json")
	web, _ := fs.Sub(embedded, "docs")
	static := http.FileServer(http.FS(web))
	mux := http.NewServeMux()
	mux.HandleFunc("/api/fs", guard(apiFs))
	mux.HandleFunc("/api/file", guard(apiFile))
	mux.HandleFunc("/api/search", guard(apiSearch))
	mux.HandleFunc("/api/git", guard(apiGit))
	mux.HandleFunc("/api/term", apiTerm)
	mux.HandleFunc("/api/installed", guard(func(w http.ResponseWriter, r *http.Request) {
		os.MkdirAll(filepath.Dir(mark), 0o755)
		os.WriteFile(mark, []byte("1"), 0o644)
		reply(w, M{"ok": true})
	}))
	mux.HandleFunc("/api/quit", guard(func(w http.ResponseWriter, r *http.Request) {
		reply(w, M{"ok": true})
		go func() { time.Sleep(200 * time.Millisecond); os.Exit(0) }()
	}))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host {
			http.Redirect(w, r, url, http.StatusFound)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		static.ServeHTTP(w, r)
	})
	open()
	http.Serve(ln, mux)
}
