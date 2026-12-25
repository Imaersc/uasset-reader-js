package main

import (
	"archive/zip"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

//go:embed runtime.zip
var g_RuntimeArchive string

var g_RuntimeID string
var g_RuntimeName string
var g_CliName string

const g_AppDirectory = "uasset-reader-js"

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		releaseOwnedConsole()
	}

	exitCode, err := run(args)
	if err != nil {
		if len(args) == 0 {
			showStartupError(err)
		} else {
			fmt.Fprintln(os.Stderr, err)
		}
	}
	os.Exit(exitCode)
}

func run(args []string) (int, error) {
	strDirectory, err := runtimeDirectory()
	if err != nil {
		return 1, fmt.Errorf("prepare UAsset Reader runtime: %w", err)
	}
	strExecutable := filepath.Join(strDirectory, g_RuntimeName)
	if len(args) == 0 {
		os.Unsetenv("ELECTRON_RUN_AS_NODE")
		process := exec.Command(strExecutable)
		if err := process.Start(); err != nil {
			return 1, err
		}
		return 0, process.Process.Release()
	}

	strScript := filepath.Join(strDirectory, "resources", g_CliName)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	process := exec.CommandContext(ctx, strExecutable, append([]string{strScript}, args...)...)
	process.Env = append(os.Environ(), "ELECTRON_RUN_AS_NODE=1", "ELECTRON_NO_ATTACH_CONSOLE=1")
	process.Stdin, process.Stdout, process.Stderr = os.Stdin, os.Stdout, os.Stderr
	process.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	err = process.Run()
	if ctx.Err() != nil {
		return 130, nil
	}
	var exitError *exec.ExitError
	if errors.As(err, &exitError) {
		return exitError.ExitCode(), nil
	}
	if err != nil {
		return 1, err
	}
	return 0, nil
}

func runtimeDirectory() (string, error) {
	strCache, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	strRoot := filepath.Join(strCache, g_AppDirectory, "runtime")
	strTarget := filepath.Join(strRoot, g_RuntimeID)
	if _, err := os.Stat(filepath.Join(strTarget, g_RuntimeName)); err == nil {
		return strTarget, nil
	}
	if err := os.MkdirAll(strRoot, 0700); err != nil {
		return "", err
	}
	strStaging, err := os.MkdirTemp(strRoot, "extract-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(strStaging)

	archive, err := zip.NewReader(strings.NewReader(g_RuntimeArchive), int64(len(g_RuntimeArchive)))
	if err != nil {
		return "", err
	}
	for _, entry := range archive.File {
		if err := unpackEntry(strStaging, entry); err != nil {
			return "", fmt.Errorf("extract %s: %w", entry.Name, err)
		}
	}
	if err := os.Rename(strStaging, strTarget); err != nil {
		if _, statErr := os.Stat(filepath.Join(strTarget, g_RuntimeName)); statErr != nil {
			return "", err
		}
	}
	return strTarget, nil
}

func unpackEntry(strDirectory string, entry *zip.File) error {
	strRelative, err := filepath.Localize(strings.TrimSuffix(entry.Name, "/"))
	if err != nil {
		return err
	}
	strTarget := filepath.Join(strDirectory, strRelative)
	if entry.Mode().IsDir() {
		return os.MkdirAll(strTarget, 0700)
	}
	if !entry.Mode().IsRegular() {
		return errors.New("unexpected archive entry type")
	}
	if err := os.MkdirAll(filepath.Dir(strTarget), 0700); err != nil {
		return err
	}
	source, err := entry.Open()
	if err != nil {
		return err
	}
	defer source.Close()
	target, err := os.OpenFile(strTarget, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(target, source)
	return errors.Join(copyErr, target.Close())
}

func releaseOwnedConsole() {
	kernel := syscall.NewLazyDLL("kernel32.dll")
	var processes [2]uint32
	count, _, _ := kernel.NewProc("GetConsoleProcessList").Call(uintptr(unsafe.Pointer(&processes[0])), uintptr(len(processes)))
	if count == 1 {
		kernel.NewProc("FreeConsole").Call()
	}
}

func showStartupError(err error) {
	const dwErrorIcon = 0x10
	strMessage := syscall.StringToUTF16Ptr(err.Error())
	strTitle := syscall.StringToUTF16Ptr("UAsset Reader")
	window := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")
	window.Call(0, uintptr(unsafe.Pointer(strMessage)), uintptr(unsafe.Pointer(strTitle)), dwErrorIcon)
}
