;; Build with wat2wasm --enable-annotations resource-name.wat -o resource-name.wasm
(module
  (@custom "kubikles.plugin"
    "{\"id\":\"resource-name\",\"name\":\"Resource Name\","
    "\"description\":\"Turn a title into a lowercase, hyphenated name of up to 63 ASCII characters.\","
    "\"api\":{\"min\":1,\"max\":1},"
    "\"contribution\":{\"kind\":\"wasm-tool\",\"permissions\":[\"wasm.execute\"]}}")
  (memory (export "memory") 1 1)

  ;; Transform the UTF-8 bytes in place. The write cursor never overtakes
  ;; the read cursor. Delay each separator until another word is found.
  (func (export "run") (param $length i32) (result i32)
    (local $read i32) (local $written i32) (local $char i32) (local $separator i32)
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $read) (local.get $length)))
        (br_if $done (i32.ge_u (local.get $written) (i32.const 63)))
        (local.set $char (i32.load8_u (local.get $read)))
        (local.set $read (i32.add (local.get $read) (i32.const 1)))

        ;; ASCII A-Z to a-z
        (if (i32.lt_u (i32.sub (local.get $char) (i32.const 65)) (i32.const 26))
          (then (local.set $char (i32.add (local.get $char) (i32.const 32)))))
        (if (i32.or
              (i32.lt_u (i32.sub (local.get $char) (i32.const 97)) (i32.const 26))
              (i32.lt_u (i32.sub (local.get $char) (i32.const 48)) (i32.const 10)))
          (then
            (if (local.get $separator)
              (then
                (br_if $done (i32.ge_u (local.get $written) (i32.const 62)))
                (i32.store8 (local.get $written) (i32.const 45))
                (local.set $written (i32.add (local.get $written) (i32.const 1)))
                (local.set $separator (i32.const 0))))
            (i32.store8 (local.get $written) (local.get $char))
            (local.set $written (i32.add (local.get $written) (i32.const 1))))
          (else
            (local.set $separator (i32.gt_u (local.get $written) (i32.const 0)))))
        (br $next)))
    (local.get $written)))
