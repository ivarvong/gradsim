// recorder.tape: the flight recorder. A flight is begun once, its log rows arrive in numbered chunks, and it is
// ended with the tick and state fingerprint the simulator reached. Every write is safe to send again: a client
// that got no answer repeats the request and nothing is stored twice. GET /flights/ID/log answers the flight's
// log as the text the simulator's replay tool reads, and only for a flight that is ended and complete.
migration 1 "flights" {
  CREATE TABLE flights(
    id TEXT PRIMARY KEY NOT NULL,
    header TEXT NOT NULL,
    state TEXT NOT NULL,
    chunks INTEGER NOT NULL,
    end_tick INTEGER NOT NULL,
    fingerprint TEXT NOT NULL
  );
  CREATE TABLE chunks(
    flight TEXT NOT NULL,
    seq INTEGER NOT NULL,
    rows TEXT NOT NULL,
    PRIMARY KEY(flight, seq)
  )
}

type FlightId = View where len(self) >= 1 and len(self) <= 64
type Seq = Int where self >= 0 and self <= 1000000
type Tick = Int where self >= 0
type Fingerprint = View where len(self) == 16

// The bodies of the three POSTs.
type Begin { Begin(id: FlightId, header: View) }
type Chunk { Chunk(seq: Seq, rows: View) }
type End { End(tick: Tick, fingerprint: Fingerprint, chunks: Seq) }

type Flight { Flight(
  id: View,
  header: View,
  state: View,
  chunks: Int,
  end_tick: Int,
  fingerprint: View
) }
type Stored { Stored(rows: View) }
type Count { Count(n: Int) }
type Began { Began(id: View, new: Bool) }
type Kept { Kept(seq: Int, new: Bool) }
type Ended { Ended(id: View, tick: Int, fingerprint: View, chunks: Int) }

fn handle(raw: View, db: Sql) -> Response {
  match request(raw) {
    Request(method: Post, path: "/flights", body) -> begin(body)
    Request(method: Post, path: "/flights/" ++ id ++ "/chunks", body) -> keep(id, body)
    Request(method: Post, path: "/flights/" ++ id ++ "/end", body) -> finish(id, body)
    Request(method: Get, path: "/flights/" ++ id ++ "/log") -> log(id)
    _ -> problem(status: 404, detail: "no such route")
  }
}

fn flight(id: View) -> Option[Flight] {
  sql_first(row: Flight, query: "SELECT * FROM flights WHERE id = :id", id)
}

fn kept(id: View) -> Int {
  match sql_first(row: Count, query: "SELECT COUNT(*) AS n FROM chunks WHERE flight = :id", id) {
    Some(value: Count(n)) -> n
    None -> 0
  }
}

// POST /flights: the flight's id is claimed, so a second run answers the flight the first made.
fn begin(body: View) -> Response {
  let Ok(value: Begin(id, header)) = decode(json: body, as: Begin) else {
    Err(error) -> problem(status: 400, detail: error)
  }
  let 1 = sql_exec(
    query: "INSERT INTO flights(id, header, state, chunks, end_tick, fingerprint) \
        VALUES (:id, :header, 'open', 0, 0, '') ON CONFLICT(id) DO NOTHING",
    id,
    header
  ) else -> json(
    status: 200,
    value: Began(id, new: False)
  )
  json(status: 201, value: Began(id, new: True))
}

// POST /flights/ID/chunks: a chunk is kept once per number, and only while the flight is open.
fn keep(id: View, body: View) -> Response {
  let Ok(value: Chunk(seq, rows)) = decode(json: body, as: Chunk) else {
    Err(error) -> problem(status: 400, detail: error)
  }
  let Some(value: Flight(state)) = flight(id) else -> problem(status: 404, detail: "no such flight")
  let True = state == "open" else -> problem(status: 409, detail: "the flight has ended")
  let 1 = sql_exec(
    query: "INSERT INTO chunks(flight, seq, rows) VALUES (:id, :seq, :rows) \
        ON CONFLICT(flight, seq) DO NOTHING",
    id,
    seq,
    rows
  ) else -> json(
    status: 200,
    value: Kept(seq, new: False)
  )
  json(status: 201, value: Kept(seq, new: True))
}

// POST /flights/ID/end: refused until every chunk has arrived, so an ended flight is a whole one.
fn finish(id: View, body: View) -> Response {
  let Ok(value: End(tick, fingerprint, chunks)) = decode(json: body, as: End) else {
    Err(error) -> problem(status: 400, detail: error)
  }
  let have = kept(id)
  let True = have == chunks else -> problem(
    status: 409,
    detail: "the flight has \(have) of \(chunks) chunks"
  )
  match sql_move(
    row: Flight,
    query: "UPDATE flights SET state = 'ended', chunks = :chunks, end_tick = :tick, fingerprint = \
        :fingerprint WHERE id = :id AND state = 'open' RETURNING *",
    id,
    chunks,
    tick,
    fingerprint
  ) {
    Moved(value: Flight(end_tick, fingerprint: print, chunks: n)) -> json(
      status: 201,
      value: Ended(id, tick: end_tick, fingerprint: print, chunks: n)
    )
    Raced(now: Flight(end_tick, fingerprint: print, chunks: n)) -> json(
      status: 200,
      value: Ended(id, tick: end_tick, fingerprint: print, chunks: n)
    )
    NoRow -> problem(status: 404, detail: "no such flight")
  }
}

// GET /flights/ID/log: the header, each chunk's rows in order, and the end line.
fn log(id: View) -> Response {
  let Some(
    value: Flight(header, state, end_tick, fingerprint)
  ) = flight(id) else -> problem(status: 404, detail: "no such flight")
  let True = state == "ended" else -> problem(status: 409, detail: "the flight has not ended")
  sql_all(row: Stored, query: "SELECT rows FROM chunks WHERE flight = :id ORDER BY seq", id)
    |> fold_rows(
      from: buf() |> append(view: header),
      by: fn(out: Buf, row: Stored) -> Buf { out |> append(view: row.rows) }
    )
    |> append(view: "end \(end_tick) \(fingerprint)\n")
    |> respond(status: 200)
}

invariant "an ended flight has every chunk it says it has" {
  SELECT f.id FROM flights f
  WHERE f.state = 'ended' AND (SELECT COUNT(*) FROM chunks c WHERE c.flight = f.id) <> f.chunks
}

invariant "no chunk belongs to a flight that was never begun" {
  SELECT c.flight FROM chunks c WHERE NOT EXISTS (SELECT 1 FROM flights f WHERE f.id = c.flight)
}
