// Package pluginwasm runs small, standalone text tools. No WASI or other host
// modules are registered. Inspection compiles code but never instantiates it.
package pluginwasm

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

const (
	MaxTextBytes    = 16 << 10
	runLimit        = 250 * time.Millisecond
	manifestSection = "kubikles.plugin"
)

func newRuntime(ctx context.Context) wazero.Runtime {
	config := wazero.NewRuntimeConfigInterpreter().
		WithCoreFeatures(api.CoreFeaturesV1).
		WithMemoryLimitPages(1).
		WithCustomSections(true).
		WithCloseOnContextDone(true)
	return wazero.NewRuntimeWithConfig(ctx, config)
}

// Limit declared sizes before compilation as well as the actual file size.
// The WebAssembly engine handles format, type and instruction validation.
func checkSections(code []byte) error {
	if len(code) < 8 || len(code) > 64<<10 || !bytes.Equal(code[:8], []byte("\x00asm\x01\x00\x00\x00")) {
		return errors.New("expected a WebAssembly 1 module up to 64 KiB")
	}
	for rest := code[8:]; len(rest) > 0; {
		id := rest[0]
		size, n := binary.Uvarint(rest[1:])
		if n <= 0 || n > 5 || size > uint64(len(rest)-n-1) {
			return errors.New("invalid WebAssembly section size")
		}
		end := n + 1 + int(size)
		section := rest[n+1 : end]
		rest = rest[end:]
		switch id {
		case 0: // custom section, including the plugin manifest
			continue
		case 1, 3, 5, 6, 7, 10, 11: // types, functions, memory, globals, exports, code, data
		default:
			return errors.New("WebAssembly tools cannot use imports, tables or startup functions")
		}
		count, n := binary.Uvarint(section)
		if n <= 0 || n > 5 || count > 256 {
			return errors.New("invalid or oversized WebAssembly section")
		}
		if id == 10 {
			if err := checkFunctions(section[n:], count); err != nil {
				return err
			}
		}
	}
	return nil
}

func checkFunctions(code []byte, count uint64) error {
	for range count {
		size, n := binary.Uvarint(code)
		if n <= 0 || n > 5 || size > uint64(len(code)-n) {
			return errors.New("invalid WebAssembly function size")
		}
		body := code[n : n+int(size)]
		code = code[n+int(size):]
		groups, n := binary.Uvarint(body)
		if n <= 0 || n > 5 || groups > 256 {
			return errors.New("invalid WebAssembly locals")
		}
		body = body[n:]
		var locals uint64
		for range groups {
			num, n := binary.Uvarint(body)
			if n <= 0 || n > 5 || n >= len(body) || num > 256-locals {
				return errors.New("WebAssembly tools support up to 256 locals per function")
			}
			locals += num
			body = body[n+1:] // skip the value type
		}
	}
	return nil
}

func compile(ctx context.Context, rt wazero.Runtime, code []byte) (wazero.CompiledModule, error) {
	if err := checkSections(code); err != nil {
		return nil, err
	}
	module, err := rt.CompileModule(ctx, code)
	if err != nil {
		return nil, fmt.Errorf("invalid WebAssembly module: %w", err)
	}
	memory := module.ExportedMemories()["memory"]
	if memory == nil || memory.Min() != 1 {
		return nil, errors.New("export one page of WebAssembly memory as memory")
	}
	run := module.ExportedFunctions()["run"]
	i32 := []api.ValueType{api.ValueTypeI32}
	if run == nil || !slices.Equal(run.ParamTypes(), i32) || !slices.Equal(run.ResultTypes(), i32) {
		return nil, errors.New("export run(i32) returning i32")
	}
	return module, nil
}

// Manifest validates the module contract and returns the embedded JSON.
func Manifest(code []byte) ([]byte, error) {
	ctx := context.Background()
	rt := newRuntime(ctx)
	defer rt.Close(ctx)
	module, err := compile(ctx, rt, code)
	if err != nil {
		return nil, err
	}
	var found []byte
	for _, section := range module.CustomSections() {
		if section.Name() == manifestSection {
			if found != nil || len(section.Data()) == 0 {
				return nil, errors.New("provide exactly one nonempty kubikles.plugin section")
			}
			found = bytes.Clone(section.Data())
		}
	}
	if found == nil {
		return nil, errors.New("missing kubikles.plugin manifest")
	}
	return found, nil
}

// Run creates a fresh instance for each invocation. The tool replaces the
// UTF-8 input at offset zero and returns the output byte length.
func Run(parent context.Context, code []byte, input string) (string, error) {
	if len(input) > MaxTextBytes || !utf8.ValidString(input) {
		return "", errors.New("enter up to 16 KiB of UTF-8 text")
	}
	ctx, cancel := context.WithTimeout(parent, runLimit)
	defer cancel()
	rt := newRuntime(ctx)
	defer rt.Close(context.Background())
	compiled, err := compile(ctx, rt, code)
	if err != nil {
		return "", err
	}
	module, err := rt.InstantiateModule(ctx, compiled, wazero.NewModuleConfig().WithStartFunctions())
	if err != nil {
		return "", errors.New("could not initialize this WebAssembly tool")
	}
	mem := module.Memory()
	if !mem.WriteString(0, input) {
		return "", errors.New("could not copy tool input")
	}
	result, err := module.ExportedFunction("run").Call(ctx, uint64(len(input)))
	if ctx.Err() != nil {
		return "", fmt.Errorf("WebAssembly tool stopped: %w", ctx.Err())
	}
	if err != nil {
		return "", errors.New("WebAssembly tool failed during execution")
	}
	if len(result) != 1 || result[0] > MaxTextBytes {
		return "", errors.New("tool output exceeds 16 KiB")
	}
	output, ok := mem.Read(0, uint32(result[0]))
	if !ok || !utf8.Valid(output) {
		return "", errors.New("tool returned invalid UTF-8 text")
	}
	return string(output), nil
}
