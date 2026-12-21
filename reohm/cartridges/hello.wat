(module
  (import "r" "text" (func $text (param i32 i32 i32 i32 i32 i32)))
  (memory (export "memory") 1)
  (data (i32.const 0) "HELLO REOHM")
  (func (export "tick") (param i32 i32 i32) (result i64)
    (call $text (i32.const 144) (i32.const 164) (i32.const 4)
                (i32.const 0x44ffed) (i32.const 0) (i32.const 11))
    i64.const 0))
