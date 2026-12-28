//! A headless smoke test for the client: connect, print the shell, optionally open a thread and
//! send a message. `cargo run -p t3-client --bin t3probe -- --help`.

use std::time::{Duration, Instant};
use t3_client::{Client, Command, ConnectionState, Event};
use t3_contracts::{ShellEvent, ThreadEvent};

struct Args {
    url: String,
    token: String,
    thread: Option<String>,
    send: Option<String>,
    stop: bool,
    seconds: u64,
    terminal_cwd: Option<String>,
    terminal_write: Option<String>,
    terminal_profile: Option<String>,
}

fn parse_args() -> Args {
    let mut args = Args {
        url: "ws://127.0.0.1:3777".to_owned(),
        token: std::env::var("T3_TOKEN").unwrap_or_default(),
        thread: None,
        send: None,
        stop: false,
        seconds: 5,
        terminal_cwd: None,
        terminal_write: None,
        terminal_profile: None,
    };
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--url" => args.url = iter.next().expect("--url needs a value"),
            "--token" => args.token = iter.next().expect("--token needs a value"),
            "--thread" => args.thread = Some(iter.next().expect("--thread needs a value")),
            "--terminal-cwd" => {
                args.terminal_cwd = Some(iter.next().expect("--terminal-cwd needs a value"))
            }
            "--terminal-write" => {
                args.terminal_write = Some(iter.next().expect("--terminal-write needs a value"))
            }
            "--terminal-profile" => {
                args.terminal_profile = Some(iter.next().expect("--terminal-profile needs a value"))
            }
            "--send" => args.send = Some(iter.next().expect("--send needs a value")),
            "--stop" => args.stop = true,
            "--seconds" => {
                args.seconds = iter
                    .next()
                    .expect("--seconds needs a value")
                    .parse()
                    .expect("--seconds must be a number")
            }
            "--help" | "-h" => {
                println!(
                    "t3probe --url <ws-url> [--token <bearer>] [--thread <id>] [--send <text>]\n\
                     \x20       [--stop] [--seconds <n>] [--terminal-cwd <path>]\n\
                     \x20       [--terminal-write <text>] [--terminal-profile <development|personal>]\n\n\
                     T3_TOKEN supplies the token instead of --token.\n\
                     --terminal-cwd with --thread opens that thread's term-1 terminal;\n\
                     --terminal-write sends the text once the terminal snapshot arrives."
                );
                std::process::exit(0);
            }
            other => {
                eprintln!("unknown argument: {other}");
                std::process::exit(2);
            }
        }
    }
    args
}

fn truncate(text: &str, max: usize) -> String {
    let flat = text.replace('\n', " ");
    if flat.chars().count() <= max {
        flat
    } else {
        let mut cut: String = flat.chars().take(max).collect();
        cut.push('…');
        cut
    }
}

fn main() {
    let args = parse_args();
    let client = Client::start();
    if let Some(thread) = args.thread.clone() {
        client.send(Command::OpenThread { thread_id: thread });
    }
    client.send(Command::Connect {
        base_url: args.url.clone(),
        token: args.token.clone(),
    });

    let deadline = Instant::now() + Duration::from_secs(args.seconds);
    let mut sent = false;
    let mut terminal_opened = false;
    let mut terminal_written = false;
    let mut printed_threads = 0;
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
        for event in client.drain() {
            match event {
                Event::Status(status) => {
                    eprintln!("[status] {:?} {:?}", status.state, status.detail);
                    if status.state == ConnectionState::Connected
                        && !sent
                        && args.send.is_some()
                        && args.thread.is_some()
                    {
                        client.send(Command::SendMessage {
                            thread_id: args.thread.clone().unwrap(),
                            text: args.send.clone().unwrap(),
                        });
                        sent = true;
                    }
                    if status.state == ConnectionState::Connected
                        && !terminal_opened
                        && args.terminal_cwd.is_some()
                        && args.thread.is_some()
                    {
                        let terminal_id = match &args.terminal_profile {
                            Some(profile) => format!("term-1-{profile}"),
                            None => "term-1".to_owned(),
                        };
                        client.send(Command::OpenTerminal {
                            thread_id: args.thread.clone().unwrap(),
                            terminal_id,
                            cwd: args.terminal_cwd.clone().unwrap(),
                            profile: args.terminal_profile.clone(),
                            cols: 120,
                            rows: 30,
                        });
                        terminal_opened = true;
                    }
                }
                Event::Shell(ShellEvent::Snapshot { snapshot, .. }) => {
                    println!(
                        "shell: {} project(s), {} active thread(s), sequence {}",
                        snapshot.projects.len(),
                        snapshot.threads.len(),
                        snapshot.snapshot_sequence
                    );
                    for project in &snapshot.projects {
                        println!("  project {}  {}", project.id, project.display_title());
                    }
                    for thread in &snapshot.threads {
                        println!(
                            "  thread  {}  [{}]  {}",
                            thread.id,
                            thread.status,
                            thread.display_title()
                        );
                    }
                    printed_threads = snapshot.threads.len();
                }
                Event::Shell(ShellEvent::ThreadUpdated { thread, .. }) => {
                    println!(
                        "  thread.updated [{}] {}",
                        thread.status,
                        thread.display_title()
                    );
                }
                Event::Shell(ShellEvent::ProjectUpdated(project)) => {
                    println!("  project.updated {}", project.display_title());
                }
                Event::Shell(ShellEvent::Synchronized) => println!("shell synchronized"),
                Event::Shell(ShellEvent::SnapshotRequired) => println!("shell needs a snapshot"),
                Event::Shell(ShellEvent::Unknown(kind)) => eprintln!("shell item ignored: {kind}"),
                Event::Shell(_) => {}
                Event::Thread { event, .. } => match event {
                    ThreadEvent::Snapshot {
                        sequence,
                        projection,
                        ..
                    } => {
                        println!(
                            "thread: {} message(s), snapshot {sequence}, thread id {}",
                            projection.messages.len(),
                            projection.thread.id
                        );
                        for message in projection.visible_messages() {
                            println!("  [{}] {}", message.role, truncate(&message.text, 160));
                        }
                    }
                    ThreadEvent::Synchronized => println!("thread synchronized"),
                    ThreadEvent::Domain { sequence, event } => {
                        println!(
                            "  thread event {sequence}: {}",
                            event
                                .get("type")
                                .and_then(|value| value.as_str())
                                .unwrap_or("?")
                        );
                    }
                    ThreadEvent::TextDelta(delta) => {
                        println!(
                            "  text-delta {} bytes at {} on {}",
                            delta.chunk.len(),
                            delta.offset,
                            delta.target
                        );
                    }
                    ThreadEvent::Unknown(kind) => eprintln!("thread item ignored: {kind}"),
                },
                Event::ThreadProjection { projection, .. } => {
                    println!("thread refresh: {} message(s)", projection.messages.len());
                    if let Some(message) = projection.messages.last() {
                        println!(
                            "  latest [{}] {}",
                            message.role,
                            truncate(&message.text, 160)
                        );
                    }
                }
                Event::Sent { sequence, .. } => println!("sent (sequence {sequence:?})"),
                Event::ThreadLaunched { thread_id } => println!("launched thread {thread_id}"),
                Event::Providers(catalog) => {
                    for provider in catalog
                        .providers
                        .iter()
                        .filter(|provider| provider.usable())
                    {
                        println!(
                            "provider {} ({}) — {} model(s)",
                            provider.display_name(),
                            provider.auth.status,
                            provider.runnable_models().count()
                        );
                    }
                }
                Event::Stopped { .. } => println!("stop accepted"),
                Event::Responded { request_id } => println!("answered {request_id}"),
                Event::ProjectCreated { title } => println!("added project {title}"),
                Event::SearchResults { query, results } => {
                    println!("search {query:?}: {} match(es)", results.matches.len())
                }
                Event::ModelFavorites(favorites) => {
                    println!("{} favorite model(s)", favorites.len())
                }
                Event::ThreadAction { message } => println!("{message}"),
                Event::ThreadDiff { thread_id, diff } => {
                    println!("diff for {thread_id}: {} patch(es)", diff.patches().len())
                }
                Event::Terminal(event) => match event {
                    t3_contracts::TerminalStreamEvent::Snapshot { snapshot } => {
                        println!(
                            "terminal {} snapshot status={} history={:?}",
                            snapshot.terminal_id,
                            snapshot.status,
                            truncate(&snapshot.history, 200)
                        );
                        if !terminal_written {
                            if let Some(text) = &args.terminal_write {
                                let mut data = text.clone();
                                if !data.ends_with('\n') {
                                    data.push('\r');
                                }
                                client.send(Command::WriteTerminal {
                                    thread_id: snapshot.thread_id.clone(),
                                    terminal_id: snapshot.terminal_id.clone(),
                                    data,
                                });
                                terminal_written = true;
                            }
                        }
                    }
                    t3_contracts::TerminalStreamEvent::Output { data, .. } => {
                        print!("{}", truncate(&data, 500));
                    }
                    t3_contracts::TerminalStreamEvent::Error { message, .. } => {
                        eprintln!("[terminal] {message}")
                    }
                    other => println!("terminal event: {}", other.terminal_id()),
                },
                Event::ProjectEntries { result, .. } => {
                    println!("entries: {} item(s)", result.entries.len())
                }
                Event::ProjectFile(result) => {
                    println!(
                        "file {}: {} byte(s)",
                        result.relative_path, result.byte_length
                    )
                }
                Event::Error { operation, message } => {
                    eprintln!("[error] {operation}: {message}");
                }
            }
        }
    }
    if args.stop {
        if let Some(thread) = args.thread {
            client.send(Command::StopThread { thread_id: thread });
            std::thread::sleep(Duration::from_millis(800));
            for event in client.drain() {
                if let Event::Error { message, .. }
                | Event::Status(t3_client::Status {
                    detail: Some(message),
                    ..
                }) = event
                {
                    eprintln!("[late] {message}");
                }
            }
        }
    }
    client.send(Command::Disconnect);
    let _ = printed_threads;
}
