package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"

	"github.com/UserExistsError/conpty"
)

func hide(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}

type winTerm struct {
	*conpty.ConPty
	once *sync.Once
}

func (t winTerm) Close() (err error) {
	t.once.Do(func() { err = t.ConPty.Close() })
	return
}

func startTerm(shell, cwd string, cols, rows int) (term, error) {
	cmd := "powershell.exe -NoLogo"
	switch shell {
	case "cmd":
		cmd = "cmd.exe"
	case "bash":
		for _, v := range []string{"ProgramFiles", "ProgramFiles(x86)", "LocalAppData"} {
			for _, sub := range []string{`Git\bin\bash.exe`, `Programs\Git\bin\bash.exe`} {
				p := filepath.Join(os.Getenv(v), sub)
				if _, e := os.Stat(p); e == nil {
					cmd = `"` + p + `" --login -i`
				}
			}
		}
	}
	p, err := conpty.Start(cmd, conpty.ConPtyDimensions(cols, rows), conpty.ConPtyWorkDir(cwd))
	if err != nil {
		return nil, err
	}
	// Endet die Shell (exit), auch die Verbindung schließen
	t := winTerm{p, &sync.Once{}}
	go func() { p.Wait(context.Background()); t.Close() }()
	return t, nil
}

// Edge oder Chrome, weil nur sie Web-Apps installieren können
func openBrowser(url string, app bool) {
	if app {
		url = "--app=" + url
	}
	for _, sub := range []string{`Microsoft\Edge\Application\msedge.exe`, `Google\Chrome\Application\chrome.exe`} {
		for _, v := range []string{"ProgramFiles(x86)", "ProgramFiles", "LocalAppData"} {
			p := filepath.Join(os.Getenv(v), sub)
			if _, e := os.Stat(p); e == nil && exec.Command(p, url).Start() == nil {
				return
			}
		}
	}
	if app {
		url = url[len("--app="):]
	}
	c := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	c.Start()
}
