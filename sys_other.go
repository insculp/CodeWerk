//go:build !windows

package main

import (
	"os"
	"os/exec"
	"runtime"

	"github.com/creack/pty"
)

func hide(c *exec.Cmd) {}

type nixTerm struct {
	*os.File
	c *exec.Cmd
}

func (t nixTerm) Resize(cols, rows int) error {
	return pty.Setsize(t.File, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
}
func (t nixTerm) Close() error {
	e := t.File.Close()
	t.c.Process.Kill()
	go t.c.Wait()
	return e
}

func startTerm(shell, cwd string, cols, rows int) (term, error) {
	sh := os.Getenv("SHELL")
	if sh == "" {
		sh = "/bin/bash"
	}
	c := exec.Command(sh)
	c.Dir = cwd
	c.Env = append(os.Environ(), "TERM=xterm-256color")
	f, err := pty.StartWithSize(c, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
	if err != nil {
		return nil, err
	}
	return nixTerm{f, c}, nil
}

func openBrowser(url string, app bool) {
	n := "xdg-open"
	if runtime.GOOS == "darwin" {
		n = "open"
	}
	exec.Command(n, url).Start()
}
