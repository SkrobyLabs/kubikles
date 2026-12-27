;; Build with wat2wasm --enable-annotations resource-name-1.1.0.wat -o resource-name-1.1.0.wasm
(module
  (@custom "kubikles.plugin"
    "{\"id\":\"resource-name\",\"name\":\"Resource Name\","
    "\"description\":\"Convert a title or camelCase service to a lowercase, hyphenated name of up to 63 ASCII characters.\","
    "\"api\":{\"min\":1,\"max\":1},"
    "\"contribution\":{\"kind\":\"wasm-tool\",\"permissions\":[\"wasm.execute\"]}}")
  (memory (export "memory") 1 1)

  ;; A new hyphen can make the output longer than the input. Build it just
  ;; past the 16 KiB input area so we never overwrite unread characters.
  (func (export "run") (param $length i32) (result i32)
    (local $read i32) (local $written i32) (local $char i32) (local $separator i32) (local $wasLower i32)
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $read) (local.get $length)))
        (br_if $done (i32.ge_u (local.get $written) (i32.const 63)))
        (local.set $char (i32.load8_u (local.get $read)))
        (local.set $read (i32.add (local.get $read) (i32.const 1)))

        ;; Preserve the word boundary between a lowercase and an uppercase letter.
        (if (i32.lt_u (i32.sub (local.get $char) (i32.const 65)) (i32.const 26))
          (then
            (if (local.get $wasLower) (then (local.set $separator (i32.const 1))))
            (local.set $wasLower (i32.const 0))
            (local.set $char (i32.add (local.get $char) (i32.const 32))))
          (else
            (local.set $wasLower (i32.lt_u (i32.sub (local.get $char) (i32.const 97)) (i32.const 26)))))
        (if (i32.or
              (i32.lt_u (i32.sub (local.get $char) (i32.const 97)) (i32.const 26))
              (i32.lt_u (i32.sub (local.get $char) (i32.const 48)) (i32.const 10)))
          (then
            (if (local.get $separator)
              (then
                (br_if $done (i32.ge_u (local.get $written) (i32.const 62)))
                (i32.store8 offset=16384 (local.get $written) (i32.const 45))
                (local.set $written (i32.add (local.get $written) (i32.const 1)))
                (local.set $separator (i32.const 0))))
            (i32.store8 offset=16384 (local.get $written) (local.get $char))
            (local.set $written (i32.add (local.get $written) (i32.const 1))))
          (else
            (local.set $separator (i32.gt_u (local.get $written) (i32.const 0)))))
        (br $next)))
    (local.set $read (i32.const 0))
    (block $copied
      (loop $copy
        (br_if $copied (i32.ge_u (local.get $read) (local.get $written)))
        (i32.store8 (local.get $read) (i32.load8_u offset=16384 (local.get $read)))
        (local.set $read (i32.add (local.get $read) (i32.const 1)))
        (br $copy)))
    (local.get $written)))
