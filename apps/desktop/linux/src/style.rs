//! What the shell draws itself, in the theme that applies.

/// The style sheet. `c` gives a role of the theme as a colour; `ansi` is its terminal's palette, whose red, green and
/// yellow say how the link is.
pub fn sheet(shape: &str, ansi: &[String], c: impl Fn(&str) -> String) -> String {
    let (big, small) = match shape {
        "square" => (0, 0),
        "crisp" => (4, 2),
        "round" => (18, 10),
        _ => (12, 6),
    };
    let roles = ["surface", "surface-raised", "text", "text-muted", "border", "accent", "on-accent"];
    let mut vars: String = roles.iter().map(|v| format!("  --{v}: {};\n", c(v))).collect();
    for (name, i) in [("bad", 1), ("good", 2), ("waits", 3)] {
        vars += &format!("  --{name}: {};\n", ansi.get(i).cloned().unwrap_or_else(|| c("accent")));
    }
    format!("window {{\n{vars}  --big: {big}px;\n  --small: {small}px;\n}}\n{}", include_str!("style.css"))
}
