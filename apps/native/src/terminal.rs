//! A small VT100/xterm screen emulator: byte text in, styled cell grid out.
//!
//! Covers the sequences shells and full-screen programs actually emit: printable
//! text (including wide characters), cursor movement, erase/insert/delete,
//! scroll regions, SGR colours (ANSI, 256, truecolour), alternate screen, and
//! the device-attribute / cursor-position replies a renderer owes the program.
//! Scrollback keeps the most recent 2,000 lines.

#[derive(Clone, Debug, PartialEq)]
pub struct Cell {
    /// Cell text (one scalar, plus any combining marks). Empty for a wide char's tail.
    pub text: String,
    pub fg: Option<(u8, u8, u8)>,
    pub bg: Option<(u8, u8, u8)>,
    pub bold: bool,
    pub dim: bool,
    pub italic: bool,
    pub underline: bool,
    pub inverse: bool,
}

impl Default for Cell {
    fn default() -> Cell {
        Cell {
            text: " ".to_owned(),
            fg: None,
            bg: None,
            bold: false,
            dim: false,
            italic: false,
            underline: false,
            inverse: false,
        }
    }
}

impl Cell {
    fn blank_with_bg(bg: Option<(u8, u8, u8)>) -> Cell {
        Cell {
            bg,
            ..Cell::default()
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Parser {
    Ground,
    Esc,
    EscIntermediate,
    Charset,
    Csi,
    Osc,
    OscEsc,
    Dcs,
    IgnoreUntilSt,
    IgnoreUntilStEsc,
}

pub struct Screen {
    cols: usize,
    rows: usize,
    grid: Vec<Vec<Cell>>,
    scrollback: Vec<Vec<Cell>>,
    cx: usize,
    cy: usize,
    pen_fg: Option<(u8, u8, u8)>,
    pen_bg: Option<(u8, u8, u8)>,
    pen_bold: bool,
    pen_dim: bool,
    pen_italic: bool,
    pen_underline: bool,
    pen_inverse: bool,
    scroll_top: usize,
    scroll_bottom: usize,
    wrap_pending: bool,
    autowrap: bool,
    cursor_visible: bool,
    alt: Option<(Vec<Vec<Cell>>, usize, usize)>,
    saved: (usize, usize),
    last_printed: Option<String>,
    parser: Parser,
    csi_params: String,
    csi_private: bool,
    replies: Vec<String>,
}

const ANSI: [(u8, u8, u8); 16] = [
    (30, 30, 46),
    (205, 49, 49),
    (13, 188, 121),
    (229, 192, 123),
    (97, 175, 239),
    (198, 120, 221),
    (86, 182, 194),
    (229, 229, 229),
    (127, 127, 127),
    (255, 85, 85),
    (85, 255, 85),
    (255, 255, 85),
    (85, 85, 255),
    (255, 85, 255),
    (85, 255, 255),
    (255, 255, 255),
];

fn color256(n: u8) -> (u8, u8, u8) {
    if (n as usize) < ANSI.len() {
        return ANSI[n as usize];
    }
    if n >= 232 {
        let v = 8 + 10 * (n - 232);
        return (v, v, v);
    }
    let n = n - 16;
    let levels = [0u8, 95, 135, 175, 215, 255];
    (
        levels[(n / 36) as usize],
        levels[((n / 6) % 6) as usize],
        levels[(n % 6) as usize],
    )
}

fn char_width(c: char) -> usize {
    let cp = c as u32;
    if (0x300..=0x36f).contains(&cp) || (0x200d..=0x200f).contains(&cp) || cp == 0xfe0f {
        return 0;
    }
    let wide = (0x1100..=0x115f).contains(&cp)
        || (0x2e80..=0xa4cf).contains(&cp) && cp != 0x303f
        || (0xac00..=0xd7a3).contains(&cp)
        || (0xf900..=0xfaff).contains(&cp)
        || (0xfe10..=0xfe19).contains(&cp)
        || (0xfe30..=0xfe6f).contains(&cp)
        || (0xff00..=0xff60).contains(&cp)
        || (0xffe0..=0xffe6).contains(&cp)
        || (0x1f300..=0x1f64f).contains(&cp)
        || (0x1f900..=0x1f9ff).contains(&cp)
        || (0x20000..=0x3fffd).contains(&cp);
    if wide { 2 } else { 1 }
}

fn blank_grid(cols: usize, rows: usize) -> Vec<Vec<Cell>> {
    vec![vec![Cell::default(); cols]; rows]
}

impl Screen {
    pub fn new(cols: usize, rows: usize) -> Screen {
        let cols = cols.max(1);
        let rows = rows.max(1);
        Screen {
            cols,
            rows,
            grid: blank_grid(cols, rows),
            scrollback: Vec::new(),
            cx: 0,
            cy: 0,
            pen_fg: None,
            pen_bg: None,
            pen_bold: false,
            pen_dim: false,
            pen_italic: false,
            pen_underline: false,
            pen_inverse: false,
            scroll_top: 0,
            scroll_bottom: rows - 1,
            wrap_pending: false,
            autowrap: true,
            cursor_visible: true,
            alt: None,
            saved: (0, 0),
            last_printed: None,
            parser: Parser::Ground,
            csi_params: String::new(),
            csi_private: false,
            replies: Vec::new(),
        }
    }

    pub fn cols(&self) -> usize {
        self.cols
    }

    pub fn rows(&self) -> usize {
        self.rows
    }

    pub fn cursor(&self) -> (usize, usize, bool) {
        (self.cx, self.cy, self.cursor_visible)
    }

    /// Renderer replies queued by device queries (DA, cursor position).
    pub fn take_replies(&mut self) -> Vec<String> {
        std::mem::take(&mut self.replies)
    }

    /// Scrollback lines followed by the visible grid.
    pub fn lines(&self) -> Vec<&Vec<Cell>> {
        self.scrollback.iter().chain(self.grid.iter()).collect()
    }

    /// For future dynamic panel resizing; the panel currently uses a fixed grid.
    #[allow(dead_code)]
    pub fn resize(&mut self, cols: usize, rows: usize) {
        let cols = cols.max(1);
        let rows = rows.max(1);
        if cols == self.cols && rows == self.rows {
            return;
        }
        let mut grid = blank_grid(cols, rows);
        for y in 0..self.rows.min(rows) {
            for x in 0..self.cols.min(cols) {
                grid[y][x] = self.grid[y][x].clone();
            }
        }
        self.grid = grid;
        self.cols = cols;
        self.rows = rows;
        self.scroll_top = 0;
        self.scroll_bottom = rows - 1;
        self.cx = self.cx.min(cols - 1);
        self.cy = self.cy.min(rows - 1);
        self.wrap_pending = false;
    }

    fn pen_cell(&self, text: String) -> Cell {
        Cell {
            text,
            fg: self.pen_fg,
            bg: self.pen_bg,
            bold: self.pen_bold,
            dim: self.pen_dim,
            italic: self.pen_italic,
            underline: self.pen_underline,
            inverse: self.pen_inverse,
        }
    }

    fn blank(&self) -> Cell {
        Cell::blank_with_bg(self.pen_bg)
    }

    pub fn feed(&mut self, text: &str) {
        for c in text.chars() {
            self.feed_char(c);
        }
    }

    fn feed_char(&mut self, c: char) {
        match self.parser {
            Parser::Ground => self.ground(c),
            Parser::Esc => self.escape(c),
            Parser::EscIntermediate => {
                // Intermediate bytes (SP, #, %, ...) then the final byte.
                if (' '..='/').contains(&c) {
                    // stay
                } else {
                    self.parser = Parser::Ground;
                }
            }
            Parser::Charset => {
                self.parser = Parser::Ground;
            }
            Parser::Csi => self.csi(c),
            Parser::Osc => match c {
                '\x07' => self.parser = Parser::Ground,
                '\x1b' => self.parser = Parser::OscEsc,
                _ => {}
            },
            Parser::OscEsc => {
                self.parser = if c == '\\' {
                    Parser::Ground
                } else {
                    Parser::Esc
                };
                if self.parser == Parser::Esc {
                    self.escape(c);
                }
            }
            Parser::Dcs | Parser::IgnoreUntilSt => match c {
                '\u{9c}' => self.parser = Parser::Ground,
                '\x1b' => self.parser = Parser::IgnoreUntilStEsc,
                _ => {}
            },
            Parser::IgnoreUntilStEsc => {
                self.parser = Parser::Ground;
                if c != '\\' {
                    self.escape(c);
                }
            }
        }
    }

    fn ground(&mut self, c: char) {
        match c {
            '\x1b' => self.parser = Parser::Esc,
            '\r' => {
                self.cx = 0;
                self.wrap_pending = false;
            }
            '\n' | '\x0b' | '\x0c' => self.linefeed(),
            '\t' => {
                self.wrap_pending = false;
                let next = (self.cx / 8 + 1) * 8;
                self.cx = next.min(self.cols - 1);
            }
            '\x08' => {
                self.cx = self.cx.saturating_sub(1);
                self.wrap_pending = false;
            }
            '\x07' | '\x00'..='\x06' | '\x0e'..='\x1a' | '\x1c'..='\x1f' | '\x7f' => {}
            _ => self.print(c),
        }
    }

    fn print(&mut self, c: char) {
        let width = char_width(c);
        if width == 0 {
            // Combining mark: merge into the previous cell when there is one.
            if self.cx > 0 || self.wrap_pending {
                let x = if self.wrap_pending {
                    self.cols - 1
                } else {
                    self.cx.saturating_sub(1)
                };
                self.grid[self.cy][x].text.push(c);
            }
            return;
        }
        if self.wrap_pending && self.autowrap {
            self.cx = 0;
            self.wrap_pending = false;
            self.linefeed();
        }
        if width == 2 && self.cx + 1 >= self.cols {
            if self.autowrap {
                self.cx = 0;
                self.linefeed();
            } else {
                return;
            }
        }
        let text = c.to_string();
        self.last_printed = Some(text.clone());
        self.grid[self.cy][self.cx] = self.pen_cell(text);
        if width == 2 {
            self.grid[self.cy][self.cx + 1] = self.pen_cell(String::new());
        }
        self.cx += width;
        if self.cx >= self.cols {
            self.cx = self.cols - 1;
            if self.autowrap {
                self.wrap_pending = true;
            }
        }
    }

    fn linefeed(&mut self) {
        self.wrap_pending = false;
        if self.cy == self.scroll_bottom {
            self.scroll_up(1);
        } else if self.cy + 1 < self.rows {
            self.cy += 1;
        }
    }

    fn scroll_up(&mut self, n: usize) {
        for _ in 0..n {
            let line = self.grid.remove(self.scroll_top);
            if self.scroll_top == 0 {
                self.scrollback.push(line);
                if self.scrollback.len() > 2000 {
                    self.scrollback.remove(0);
                }
            }
            let at = if self.scroll_bottom + 1 <= self.rows {
                self.scroll_bottom
            } else {
                self.rows - 1
            };
            self.grid.insert(at, vec![self.blank(); self.cols]);
        }
    }

    fn scroll_down(&mut self, n: usize) {
        for _ in 0..n {
            self.grid.remove(self.scroll_bottom);
            self.grid
                .insert(self.scroll_top, vec![self.blank(); self.cols]);
        }
    }

    fn escape(&mut self, c: char) {
        self.parser = Parser::Ground;
        match c {
            '[' => {
                self.parser = Parser::Csi;
                self.csi_params.clear();
                self.csi_private = false;
            }
            ']' => self.parser = Parser::Osc,
            'P' => self.parser = Parser::Dcs,
            'X' | '^' | '_' => self.parser = Parser::IgnoreUntilSt,
            '(' | ')' | '*' | '+' | '-' | '.' | '/' => self.parser = Parser::Charset,
            '7' => self.saved = (self.cx, self.cy),
            '8' => {
                self.cx = self.saved.0.min(self.cols - 1);
                self.cy = self.saved.1.min(self.rows - 1);
                self.wrap_pending = false;
            }
            'D' => self.linefeed(),
            'E' => {
                self.cx = 0;
                self.linefeed();
            }
            'M' => {
                if self.cy == self.scroll_top {
                    self.scroll_down(1);
                } else {
                    self.cy = self.cy.saturating_sub(1);
                }
            }
            'c' => self.full_reset(),
            'H' | '=' | '>' | '\\' => {}
            ' ' | '#' | '%' => self.parser = Parser::EscIntermediate,
            _ => {}
        }
    }

    fn full_reset(&mut self) {
        let (cols, rows) = (self.cols, self.rows);
        *self = Screen::new(cols, rows);
    }

    fn params(&self) -> Vec<Option<i64>> {
        if self.csi_params.is_empty() {
            return Vec::new();
        }
        self.csi_params
            .split(';')
            .map(|part| part.parse::<i64>().ok())
            .collect()
    }

    fn param(&self, params: &[Option<i64>], index: usize, default: usize) -> usize {
        params
            .get(index)
            .copied()
            .flatten()
            .map(|value| value.max(0) as usize)
            .unwrap_or(default)
    }

    fn csi(&mut self, c: char) {
        if c == '?' && self.csi_params.is_empty() {
            self.csi_private = true;
            return;
        }
        if ('0'..='?').contains(&c) || c == ':' {
            self.csi_params.push(c);
            return;
        }
        if (' '..='/').contains(&c) {
            return; // intermediate bytes: SGR ':' forms and friends are skipped
        }
        self.parser = Parser::Ground;
        let params = self.params();
        match c {
            'A' => self.cy = self.cy.saturating_sub(self.param(&params, 0, 1).max(1)),
            'B' | 'e' => self.cy = (self.cy + self.param(&params, 0, 1).max(1)).min(self.rows - 1),
            'C' | 'a' => self.cx = (self.cx + self.param(&params, 0, 1).max(1)).min(self.cols - 1),
            'D' => self.cx = self.cx.saturating_sub(self.param(&params, 0, 1).max(1)),
            'E' => {
                self.cy = (self.cy + self.param(&params, 0, 1).max(1)).min(self.rows - 1);
                self.cx = 0;
            }
            'F' => {
                self.cy = self.cy.saturating_sub(self.param(&params, 0, 1).max(1));
                self.cx = 0;
            }
            'G' => {
                self.cx = self
                    .param(&params, 0, 1)
                    .saturating_sub(1)
                    .min(self.cols - 1)
            }
            'H' | 'f' => {
                self.cy = self
                    .param(&params, 0, 1)
                    .saturating_sub(1)
                    .min(self.rows - 1);
                self.cx = self
                    .param(&params, 1, 1)
                    .saturating_sub(1)
                    .min(self.cols - 1);
            }
            'd' => {
                self.cy = self
                    .param(&params, 0, 1)
                    .saturating_sub(1)
                    .min(self.rows - 1)
            }
            'J' => self.erase_display(self.param(&params, 0, 0)),
            'K' => self.erase_line(self.param(&params, 0, 0)),
            'L' => {
                let n = self.param(&params, 0, 1).max(1);
                if self.cy >= self.scroll_top && self.cy <= self.scroll_bottom {
                    for _ in 0..n {
                        self.grid.remove(self.scroll_bottom);
                        self.grid.insert(self.cy, vec![self.blank(); self.cols]);
                    }
                }
            }
            'M' => {
                let n = self.param(&params, 0, 1).max(1);
                if self.cy >= self.scroll_top && self.cy <= self.scroll_bottom {
                    for _ in 0..n {
                        self.grid.remove(self.cy);
                        self.grid
                            .insert(self.scroll_bottom, vec![self.blank(); self.cols]);
                    }
                }
            }
            'P' => {
                let n = self.param(&params, 0, 1).max(1);
                let blank = self.blank();
                let row = &mut self.grid[self.cy];
                for _ in 0..n.min(row.len() - self.cx) {
                    row.remove(self.cx);
                    row.push(blank.clone());
                }
            }
            '@' => self.insert_blank_chars(self.param(&params, 0, 1).max(1)),
            'X' => {
                let n = self.param(&params, 0, 1).max(1);
                for x in self.cx..(self.cx + n).min(self.cols) {
                    let blank = self.blank();
                    self.grid[self.cy][x] = blank;
                }
            }
            'S' => self.scroll_up(self.param(&params, 0, 1).max(1)),
            'T' => self.scroll_down(self.param(&params, 0, 1).max(1)),
            'b' => {
                if let Some(text) = self.last_printed.clone() {
                    let n = self.param(&params, 0, 1).max(1);
                    for _ in 0..n {
                        for c in text.chars() {
                            self.print(c);
                        }
                    }
                }
            }
            'r' if !self.csi_private => {
                let top = self.param(&params, 0, 1).saturating_sub(1);
                let bottom = self.param(&params, 1, self.rows).saturating_sub(1);
                if top < bottom && bottom < self.rows {
                    self.scroll_top = top;
                    self.scroll_bottom = bottom;
                }
                self.cx = 0;
                self.cy = 0;
                self.wrap_pending = false;
            }
            's' if !self.csi_private => self.saved = (self.cx, self.cy),
            'u' if !self.csi_private => {
                self.cx = self.saved.0.min(self.cols - 1);
                self.cy = self.saved.1.min(self.rows - 1);
                self.wrap_pending = false;
            }
            'm' if !self.csi_private => self.sgr(&params),
            'c' => self.replies.push("\x1b[?62c".to_owned()),
            'n' => {
                if self.param(&params, 0, 0) == 6 {
                    self.replies
                        .push(format!("\x1b[{};{}R", self.cy + 1, self.cx + 1));
                }
            }
            'g' | 'q' | 't' => {}
            'h' | 'l' => {
                let enable = c == 'h';
                if self.csi_private {
                    for param in &params {
                        match param {
                            Some(1049) | Some(47) | Some(1047) => {
                                if enable {
                                    self.enter_alt();
                                } else {
                                    self.leave_alt();
                                }
                            }
                            Some(25) => self.cursor_visible = enable,
                            Some(7) => {
                                self.autowrap = enable;
                                self.wrap_pending = false;
                            }
                            _ => {}
                        }
                    }
                }
            }
            _ => {}
        }
    }

    fn enter_alt(&mut self) {
        if self.alt.is_none() {
            let saved_grid = std::mem::replace(&mut self.grid, blank_grid(self.cols, self.rows));
            self.alt = Some((saved_grid, self.cx, self.cy));
            self.cx = 0;
            self.cy = 0;
        }
    }

    fn leave_alt(&mut self) {
        if let Some((grid, cx, cy)) = self.alt.take() {
            self.grid = grid;
            self.cx = cx.min(self.cols - 1);
            self.cy = cy.min(self.rows - 1);
        }
    }

    fn insert_blank_chars(&mut self, n: usize) {
        let blank = self.blank();
        let row = &mut self.grid[self.cy];
        for _ in 0..n.min(self.cols - self.cx) {
            row.remove(self.cols - 1);
            row.insert(self.cx, blank.clone());
        }
    }

    fn erase_line(&mut self, mode: usize) {
        let (start, end) = match mode {
            1 => (0, self.cx + 1),
            2 => (0, self.cols),
            _ => (self.cx, self.cols),
        };
        for x in start..end.min(self.cols) {
            let blank = self.blank();
            self.grid[self.cy][x] = blank;
        }
    }

    fn erase_display(&mut self, mode: usize) {
        match mode {
            1 => {
                for y in 0..self.cy {
                    self.grid[y] = vec![self.blank(); self.cols];
                }
                self.erase_line(1);
            }
            2 | 3 => {
                self.grid = blank_grid(self.cols, self.rows);
            }
            _ => {
                self.erase_line(0);
                for y in (self.cy + 1)..self.rows {
                    self.grid[y] = vec![self.blank(); self.cols];
                }
            }
        }
    }

    fn sgr(&mut self, params: &[Option<i64>]) {
        let mut muteffective: Vec<i64> = params.iter().map(|param| param.unwrap_or(0)).collect();
        if muteffective.is_empty() {
            muteffective.push(0);
        }
        let mut i = 0;
        while i < muteffective.len() {
            let code = muteffective[i];
            match code {
                0 => {
                    self.pen_fg = None;
                    self.pen_bg = None;
                    self.pen_bold = false;
                    self.pen_dim = false;
                    self.pen_italic = false;
                    self.pen_underline = false;
                    self.pen_inverse = false;
                }
                1 => self.pen_bold = true,
                2 => self.pen_dim = true,
                3 => self.pen_italic = true,
                4 => self.pen_underline = true,
                7 => self.pen_inverse = true,
                22 => {
                    self.pen_bold = false;
                    self.pen_dim = false;
                }
                23 => self.pen_italic = false,
                24 => self.pen_underline = false,
                27 => self.pen_inverse = false,
                30..=37 => self.pen_fg = Some(ANSI[(code - 30) as usize]),
                38 | 48 => {
                    let is_fg = code == 38;
                    if i + 2 < muteffective.len() && muteffective[i + 1] == 5 {
                        let color = color256(muteffective[i + 2].clamp(0, 255) as u8);
                        if is_fg {
                            self.pen_fg = Some(color);
                        } else {
                            self.pen_bg = Some(color);
                        }
                        i += 2;
                    } else if i + 4 < muteffective.len() && muteffective[i + 1] == 2 {
                        let color = (
                            muteffective[i + 2].clamp(0, 255) as u8,
                            muteffective[i + 3].clamp(0, 255) as u8,
                            muteffective[i + 4].clamp(0, 255) as u8,
                        );
                        if is_fg {
                            self.pen_fg = Some(color);
                        } else {
                            self.pen_bg = Some(color);
                        }
                        i += 4;
                    }
                }
                39 => self.pen_fg = None,
                40..=47 => self.pen_bg = Some(ANSI[(code - 40) as usize]),
                49 => self.pen_bg = None,
                58 => {
                    // Underline colour: consume its operands, keep the pen.
                    if i + 2 < muteffective.len() && muteffective[i + 1] == 5 {
                        i += 2;
                    } else if i + 4 < muteffective.len() && muteffective[i + 1] == 2 {
                        i += 4;
                    }
                }
                90..=97 => self.pen_fg = Some(ANSI[(code - 90 + 8) as usize]),
                100..=107 => self.pen_bg = Some(ANSI[(code - 100 + 8) as usize]),
                _ => {}
            }
            i += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text_of(screen: &Screen) -> Vec<String> {
        screen
            .lines()
            .iter()
            .map(|line| {
                line.iter()
                    .map(|cell| cell.text.clone())
                    .collect::<String>()
                    .trim_end()
                    .to_owned()
            })
            .collect()
    }

    #[test]
    fn prints_and_moves_to_the_next_line() {
        let mut screen = Screen::new(10, 3);
        screen.feed("hello\r\nworld");
        assert_eq!(text_of(&screen)[0], "hello");
        assert_eq!(text_of(&screen)[1], "world");
    }

    #[test]
    fn wraps_at_the_right_margin() {
        let mut screen = Screen::new(5, 3);
        screen.feed("abcdefgh");
        let lines = text_of(&screen);
        assert_eq!(lines[0], "abcde");
        assert_eq!(lines[1], "fgh");
    }

    #[test]
    fn the_prompt_arrow_takes_one_cell() {
        let mut screen = Screen::new(10, 2);
        screen.feed("➜ ~");
        assert_eq!(text_of(&screen)[0], "➜ ~");
    }

    #[test]
    fn cursor_up_overwrites() {
        let mut screen = Screen::new(10, 3);
        screen.feed("one\r\ntwo\x1b[A\rX");
        assert_eq!(text_of(&screen)[0], "Xne");
        assert_eq!(text_of(&screen)[1], "two");
    }

    #[test]
    fn sgr_colour_and_reset() {
        let mut screen = Screen::new(10, 2);
        screen.feed("\x1b[31mred\x1b[0mplain");
        let line = &screen.lines()[0];
        assert_eq!(line[0].fg, Some(ANSI[1]));
        assert_eq!(line[3].fg, None);
    }

    #[test]
    fn truecolour_and_256() {
        let mut screen = Screen::new(10, 2);
        screen.feed("\x1b[38;2;10;20;30mA\x1b[38;5;196mB");
        let line = &screen.lines()[0];
        assert_eq!(line[0].fg, Some((10, 20, 30)));
        assert_eq!(line[1].fg, Some((255, 0, 0)));
    }

    #[test]
    fn erase_line_from_cursor() {
        let mut screen = Screen::new(10, 2);
        screen.feed("abcdef\r\x1b[3C\x1b[K");
        assert_eq!(text_of(&screen)[0], "abc");
    }

    #[test]
    fn scrolls_into_scrollback() {
        let mut screen = Screen::new(10, 2);
        screen.feed("l1\r\nl2\r\nl3");
        let lines = text_of(&screen);
        assert_eq!(lines[0], "l1");
        assert_eq!(lines[1], "l2");
        assert_eq!(lines[2], "l3");
    }

    #[test]
    fn alternate_screen_restores_the_main_grid() {
        let mut screen = Screen::new(10, 2);
        screen.feed("main\x1b[?1049hALT\x1b[?1049l!");
        assert_eq!(text_of(&screen)[0], "main!");
    }

    #[test]
    fn answers_device_queries() {
        let mut screen = Screen::new(10, 2);
        screen.feed("\x1b[6n\x1b[c");
        assert_eq!(screen.take_replies(), vec!["\x1b[1;1R", "\x1b[?62c"]);
    }

    #[test]
    fn osc_sequences_are_consumed_not_printed() {
        let mut screen = Screen::new(10, 2);
        screen.feed("\x1b]8;;http://example.test\x07link\x1b]8;;\x07");
        assert_eq!(text_of(&screen)[0], "link");
    }
}
