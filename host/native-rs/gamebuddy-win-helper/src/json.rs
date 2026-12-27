use std::io::{self, BufRead, BufReader, Read};

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Value {
    Null,
    Bool(bool),
    Number(String),
    String(String),
    Array(Vec<Value>),
    Object(Vec<(String, Value)>),
}

impl Value {
    pub(crate) fn as_object(&self) -> Option<&[(String, Value)]> {
        match self {
            Value::Object(entries) => Some(entries),
            _ => None,
        }
    }

    pub(crate) fn as_string(&self) -> Option<&str> {
        match self {
            Value::String(value) => Some(value),
            _ => None,
        }
    }

    pub(crate) fn json_int32(&self) -> Option<i32> {
        match self {
            Value::Number(raw) => {
                if raw
                    .as_bytes()
                    .iter()
                    .any(|b| matches!(b, b'.' | b'e' | b'E'))
                {
                    return None;
                }
                let value = raw.parse::<i64>().ok()?;
                i32::try_from(value).ok()
            }
            _ => None,
        }
    }

    pub(crate) fn is_zero_like(&self) -> bool {
        match self {
            Value::Number(raw) => raw
                .parse::<f64>()
                .map(|value| value == 0.0)
                .unwrap_or(false),
            Value::String(value) => value == "0",
            Value::Bool(value) => !*value,
            _ => false,
        }
    }

    pub(crate) fn compact_ps(&self) -> String {
        let mut output = String::new();
        self.write_compact_ps(&mut output);
        output
    }

    fn write_compact_ps(&self, output: &mut String) {
        match self {
            Value::Null => output.push_str("null"),
            Value::Bool(true) => output.push_str("true"),
            Value::Bool(false) => output.push_str("false"),
            Value::Number(raw) => output.push_str(raw),
            Value::String(value) => write_json_string_ps(value, output),
            Value::Array(values) => {
                output.push('[');
                for (index, value) in values.iter().enumerate() {
                    if index > 0 {
                        output.push(',');
                    }
                    value.write_compact_ps(output);
                }
                output.push(']');
            }
            Value::Object(entries) => {
                output.push('{');
                for (index, (key, value)) in entries.iter().enumerate() {
                    if index > 0 {
                        output.push(',');
                    }
                    write_json_string_ps(key, output);
                    output.push(':');
                    value.write_compact_ps(output);
                }
                output.push('}');
            }
        }
    }
}

pub(crate) fn write_json_string_ps(value: &str, output: &mut String) {
    output.push('"');
    for ch in value.chars() {
        match ch {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            '\u{08}' => output.push_str("\\b"),
            '\u{0C}' => output.push_str("\\f"),
            '<' => output.push_str("\\u003c"),
            '>' => output.push_str("\\u003e"),
            '&' => output.push_str("\\u0026"),
            '\'' => output.push_str("\\u0027"),
            ch if (ch as u32) < 0x20 => {
                output.push_str(&format!("\\u{:04x}", ch as u32));
            }
            ch => output.push(ch),
        }
    }
    output.push('"');
}

pub(crate) fn json_string_ps(value: &str) -> String {
    let mut output = String::new();
    write_json_string_ps(value, &mut output);
    output
}

pub(crate) fn parse(input: &str) -> Result<Value, ()> {
    let mut parser = Parser {
        input,
        bytes: input.as_bytes(),
        pos: 0,
    };
    parser.skip_whitespace();
    let value = parser.parse_value()?;
    parser.skip_whitespace();
    if parser.pos != parser.bytes.len() {
        return Err(());
    }
    Ok(value)
}

struct Parser<'a> {
    input: &'a str,
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn skip_whitespace(&mut self) {
        while let Some(byte) = self.bytes.get(self.pos) {
            if matches!(byte, b' ' | b'\t' | b'\r' | b'\n') {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self) -> Result<Value, ()> {
        self.skip_whitespace();
        match self.peek() {
            Some(b'{') => self.parse_object(),
            Some(b'[') => self.parse_array(),
            Some(b'"') => Ok(Value::String(self.parse_string()?)),
            Some(b't') => {
                self.expect_literal("true")?;
                Ok(Value::Bool(true))
            }
            Some(b'f') => {
                self.expect_literal("false")?;
                Ok(Value::Bool(false))
            }
            Some(b'n') => {
                self.expect_literal("null")?;
                Ok(Value::Null)
            }
            Some(b'-') | Some(b'0'..=b'9') => self.parse_number(),
            _ => Err(()),
        }
    }

    fn expect_literal(&mut self, literal: &str) -> Result<(), ()> {
        if self.bytes[self.pos..].starts_with(literal.as_bytes()) {
            self.pos += literal.len();
            Ok(())
        } else {
            Err(())
        }
    }

    fn parse_object(&mut self) -> Result<Value, ()> {
        self.pos += 1;
        self.skip_whitespace();
        let mut entries: Vec<(String, Value)> = Vec::new();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Value::Object(entries));
        }
        loop {
            self.skip_whitespace();
            if self.peek() != Some(b'"') {
                return Err(());
            }
            let key = self.parse_string()?;
            self.skip_whitespace();
            if self.peek() != Some(b':') {
                return Err(());
            }
            self.pos += 1;
            let value = self.parse_value()?;
            if let Some(existing) = entries.iter_mut().find(|(name, _)| name == &key) {
                existing.1 = value;
            } else {
                entries.push((key, value));
            }
            self.skip_whitespace();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(Value::Object(entries));
                }
                _ => return Err(()),
            }
        }
    }

    fn parse_array(&mut self) -> Result<Value, ()> {
        self.pos += 1;
        self.skip_whitespace();
        let mut values = Vec::new();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Value::Array(values));
        }
        loop {
            values.push(self.parse_value()?);
            self.skip_whitespace();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Value::Array(values));
                }
                _ => return Err(()),
            }
        }
    }

    fn parse_string(&mut self) -> Result<String, ()> {
        if self.peek() != Some(b'"') {
            return Err(());
        }
        self.pos += 1;
        let mut output = String::new();
        loop {
            let byte = self.peek().ok_or(())?;
            if byte == b'"' {
                self.pos += 1;
                return Ok(output);
            }
            if byte == b'\\' {
                self.pos += 1;
                let escaped = self.peek().ok_or(())?;
                self.pos += 1;
                match escaped {
                    b'"' => output.push('"'),
                    b'\\' => output.push('\\'),
                    b'/' => output.push('/'),
                    b'b' => output.push('\u{08}'),
                    b'f' => output.push('\u{0C}'),
                    b'n' => output.push('\n'),
                    b'r' => output.push('\r'),
                    b't' => output.push('\t'),
                    b'u' => {
                        let first = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&first) {
                            if self.peek() != Some(b'\\') {
                                return Err(());
                            }
                            self.pos += 1;
                            if self.peek() != Some(b'u') {
                                return Err(());
                            }
                            self.pos += 1;
                            let second = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&second) {
                                return Err(());
                            }
                            let combined = 0x10000
                                + (((first - 0xD800) as u32) << 10)
                                + (second - 0xDC00) as u32;
                            output.push(char::from_u32(combined).ok_or(())?);
                        } else if (0xDC00..=0xDFFF).contains(&first) {
                            return Err(());
                        } else {
                            output.push(char::from_u32(first as u32).ok_or(())?);
                        }
                    }
                    _ => return Err(()),
                }
                continue;
            }
            if byte < 0x20 {
                return Err(());
            }
            let remaining = &self.input[self.pos..];
            let ch = remaining.chars().next().ok_or(())?;
            output.push(ch);
            self.pos += ch.len_utf8();
        }
    }

    fn parse_hex4(&mut self) -> Result<u16, ()> {
        if self.pos + 4 > self.bytes.len() {
            return Err(());
        }
        let slice = &self.bytes[self.pos..self.pos + 4];
        let mut value: u16 = 0;
        for byte in slice {
            let digit = match byte {
                b'0'..=b'9' => u16::from(byte - b'0'),
                b'a'..=b'f' => u16::from(byte - b'a') + 10,
                b'A'..=b'F' => u16::from(byte - b'A') + 10,
                _ => return Err(()),
            };
            value = (value << 4) | digit;
        }
        self.pos += 4;
        Ok(value)
    }

    fn parse_number(&mut self) -> Result<Value, ()> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => {
                self.pos += 1;
                if matches!(self.peek(), Some(b'0'..=b'9')) {
                    return Err(());
                }
            }
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(()),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e') | Some(b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+') | Some(b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        Ok(Value::Number(self.input[start..self.pos].to_string()))
    }
}

pub(crate) struct LineReader<R: Read> {
    reader: BufReader<R>,
    pending: Option<u8>,
}

impl<R: Read> LineReader<R> {
    pub(crate) fn new(reader: R) -> Self {
        Self {
            reader: BufReader::new(reader),
            pending: None,
        }
    }

    fn read_byte(&mut self) -> io::Result<Option<u8>> {
        if let Some(byte) = self.pending.take() {
            return Ok(Some(byte));
        }
        let buffer = self.reader.fill_buf()?;
        if buffer.is_empty() {
            return Ok(None);
        }
        let byte = buffer[0];
        self.reader.consume(1);
        Ok(Some(byte))
    }

    pub(crate) fn read_line(&mut self) -> io::Result<Option<Vec<u8>>> {
        let mut line = Vec::new();
        let mut saw_any = false;
        loop {
            match self.read_byte()? {
                None => {
                    if !saw_any {
                        return Ok(None);
                    }
                    return Ok(Some(line));
                }
                Some(b'\n') => return Ok(Some(line)),
                Some(b'\r') => {
                    match self.read_byte()? {
                        Some(b'\n') => {}
                        Some(other) => self.pending = Some(other),
                        None => {}
                    }
                    return Ok(Some(line));
                }
                Some(other) => {
                    saw_any = true;
                    line.push(other);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;
    use proptest::test_runner::RngSeed;

    fn property_config() -> ProptestConfig {
        let mut config = ProptestConfig::with_cases(256);
        config.rng_seed = RngSeed::Fixed(0x6a73_6f6e);
        config.failure_persistence = None;
        config
    }

    fn token_strategy() -> impl Strategy<Value = String> {
        prop_oneof![
            any::<char>().prop_map(|ch| ch.to_string()),
            any::<u16>().prop_map(|value| format!("\\u{:04x}", value)),
            any::<u16>().prop_map(|value| format!("\\u{:04x}", 0xD800 + value % 0x400)),
            any::<u16>().prop_map(|value| format!("\\u{:04x}", 0xDC00 + value % 0x400)),
            Just(String::from("\\")),
            Just(String::from("\"")),
            Just(String::from("\\u")),
            Just(String::from("\\uD83D\\uDE00")),
            Just(String::from("\\uD800\\uD800")),
            Just(String::from("{")),
            Just(String::from("}")),
            Just(String::from("[")),
            Just(String::from("]")),
            Just(String::from(",")),
            Just(String::from(":")),
            Just(String::from("null")),
            Just(String::from("true")),
            Just(String::from("false")),
            Just(String::from("-")),
            Just(String::from("1e+")),
            Just(String::from(".")),
            Just(String::from("\u{0}")),
        ]
    }

    fn document_strategy() -> impl Strategy<Value = String> {
        prop_oneof![
            any::<String>(),
            proptest::collection::vec(token_strategy(), 0..=64).prop_map(|tokens| tokens.concat()),
            (
                proptest::collection::vec(token_strategy(), 0..=40),
                any::<bool>()
            )
                .prop_map(|(tokens, quoted)| {
                    let body = tokens.concat();
                    if quoted {
                        format!("\"{}\"", body)
                    } else {
                        body
                    }
                }),
            (0u8..=80, 0u8..=80).prop_map(|(open, close)| {
                let mut text = String::new();
                for _ in 0..open {
                    text.push('[');
                }
                for _ in 0..close {
                    text.push(']');
                }
                text
            }),
            (0u8..=40, any::<bool>()).prop_map(|(depth, objects)| {
                let mut text = String::new();
                for _ in 0..depth {
                    if objects {
                        text.push_str("{\"k\":");
                    } else {
                        text.push('[');
                    }
                }
                text.push('0');
                for _ in 0..depth {
                    if objects {
                        text.push('}');
                    } else {
                        text.push(']');
                    }
                }
                text
            }),
        ]
    }

    proptest! {
        #![proptest_config(property_config())]

        #[test]
        fn parser_never_panics_on_arbitrary_strings(input in any::<String>()) {
            let _ = parse(&input);
        }

        #[test]
        fn parser_never_panics_on_arbitrary_documents(document in document_strategy()) {
            let _ = parse(&document);
        }

        #[test]
        fn escaper_round_trips_arbitrary_utf8_strings_through_parser(input in any::<String>()) {
            let encoded = json_string_ps(&input);
            prop_assert_eq!(parse(&encoded), Ok(Value::String(input)));
        }

        #[test]
        fn compact_ps_round_trips_arbitrary_strings_through_parser(input in any::<String>()) {
            let mut escaped = String::new();
            write_json_string_ps(&input, &mut escaped);
            let value = Value::Object(vec![(String::from("key"), Value::String(input))]);
            let compact = value.compact_ps();
            prop_assert!(compact.contains(&escaped));
            prop_assert_eq!(parse(&compact), Ok(value));
        }
    }
}
