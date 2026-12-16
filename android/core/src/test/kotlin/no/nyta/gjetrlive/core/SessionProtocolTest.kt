package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * The spec-05 messages (4.1-4.5) from the spec's shapes. fixtures/protocol (the host track's) is checked
 * by ProtocolTest once it lands; these pin the Kotlin side, in particular explicit nulls, which must
 * survive a round trip (`pending: null`, `md: null`, `prompt: null`).
 */
class SessionProtocolTest {
    private fun host(text: String): HostMessage = Protocol.decodeHostText(text) ?: error("unknown t")
    private fun client(text: String): ClientMessage = Protocol.decodeClient(Protocol.parse(text)) ?: error("unknown t")
    private fun assertRoundTripHost(text: String) = assertEquals(Protocol.parse(text), Protocol.encodeHost(host(text)))
    private fun assertRoundTripClient(text: String) = assertEquals(Protocol.parse(text), Protocol.encodeClient(client(text)))

    private fun rejected(block: () -> Unit) {
        try {
            block()
            fail("accepted")
        } catch (_: ProtocolException) {
            // expected
        }
    }

    private val picker = """{"current":{"id":"gpt-5.5","label":"GPT-5.5"},"asOf":"live","options":[{"id":"gpt-5.5","label":"GPT-5.5","description":"fast"}],
        "scopes":["session"],"enabled":true}"""
    private val info = """{"agent":"codex","agentVersion":"0.174.0","title":"Fix tests","cwd":"/home/user/x","branch":"main",
        "model":$picker,"effort":null,"mode":{"current":null,"options":[],"scopes":[],"enabled":false,"why":"Not changeable from here yet",
        "confirm":{"full":"Full tilgang?"}},"context":{"used":23000,"window":1000000,"windowSource":"agent","warn":false},
        "limits":[{"name":"5h","usedPercent":12.5}],"diag":{"raw":{"unknown-line":3},"sourceVersion":"2.1.318"}}"""

    /** One of every item type. */
    private val items = listOf(
        """{"key":"text:a","t":"text","md":"**Ja**","phase":"final","headings":[{"level":2,"text":"Plan"}],"cut":{"omitted":12}}""",
        """{"key":"thinking:a","t":"thinking","md":null}""",
        """{"key":"thinking:b","t":"thinking","md":"hmm","seconds":12}""",
        """{"key":"thinking:c","t":"thinking","md":"hmm","seconds":1.5}""",
        """{"key":"g:c1","t":"tools","state":"settled","counts":{"read":3,"command":2},"failed":1,"durationMs":72000,"calls":[
            {"id":"c1","kind":"read","name":"Read","title":"src/a.ts","status":"done"},
            {"id":"c2","kind":"command","name":"Bash","title":"npm test","status":"error","exitCode":1,"durationMs":3000,"output":"FAIL","outputCut":{"omitted":4000}},
            {"id":"c3","kind":"other","name":"weird","title":"weird","status":"unknown","raw":"{}"},
            {"id":"c4","kind":"agent","name":"Task","title":"Explore","status":"running","continues":"c1",
             "subagent":{"label":"Explore","running":true,"calls":4,"latest":"Leste a.ts","reportMd":"done","reportCut":{"omitted":1}}}],"more":3}""",
        """{"key":"change:c5","t":"change","path":"src/a.ts","op":"edited","added":3,"removed":1,"status":"done"}""",
        """{"key":"sources:c6","t":"sources","query":"kotlin","links":[{"url":"https://kotlinlang.org","title":"Kotlin"}]}""",
        """{"key":"steer:u2","t":"steer","text":"og fiks testene","spoken":true}""",
        """{"key":"notice:n1","t":"notice","text":"Modell byttet","tone":"info","at":"2026-12-12T11:18:00Z"}""",
        """{"key":"compaction:k1","t":"compaction","md":null,"trigger":"auto","preTokens":170000,"postTokens":9000}""",
        """{"key":"shell:s1","t":"shell","command":"ls","stdout":null,"stderr":""}""",
        """{"key":"todo:t1","t":"todo","explanation":"First","items":[{"text":"a","status":"completed"},{"text":"b","status":"in_progress"}]}""",
        """{"key":"asked:q1","t":"asked","dismissed":false,"questions":[{"header":"Valg","question":"Hvilken?","options":["A","B"],"chosen":["A"],"other":"C"}]}""",
        """{"key":"plan:p1","t":"plan","md":"# Plan","outcome":"approved","feedback":"ok"}""",
        """{"key":"diff:d1","t":"diff","unified":"--- a\n+++ b\n","files":["a"]}""",
        """{"key":"image:i1","t":"image","mediaType":"image/png","ref":"img1"}""",
    )

    private fun turn(id: String, n: Int, items: String = "[]", prompt: String = """{"text":"hello"}""") =
        """{"id":"$id","n":$n,"prompt":$prompt,"items":$items,"live":false,"outcome":"completed","startedAt":"2026-12-12T11:17:00Z",
           "endedAt":"2026-12-12T11:18:00Z","workedMs":78000,"waitedMs":18000,"backgroundRunning":1}"""

    private val pendings = listOf(
        """{"kind":"question","id":"q1","answerable":{"now":"later","why":"fase 3","voice":true},"questions":[{"header":"H","question":"Q?",
            "multiSelect":false,"options":[{"label":"A","description":"a","recommended":true},{"label":"B"}]}],"allowOther":true}""",
        """{"kind":"permission","id":"p1","answerable":{"now":"later","voice":true},"tool":"Bash","title":"rm -rf build","command":"rm -rf build",
            "body":"…","bodyCut":{"omitted":5},"reason":"clean","options":[{"id":"allow","label":"Yes"},{"id":"allow-always","label":"Yes, and don't ask again"},{"id":"deny","label":"No"}]}""",
        """{"kind":"plan","id":"pl1","answerable":{"now":"later","voice":false},"md":"# Plan","slug":"x"}""",
        """{"kind":"trust","id":"tr1","answerable":{"now":"yes","voice":true},"folder":"/home/user/new"}""",
        """{"kind":"codex-command","id":"b:1:r7","answerable":{"now":"yes","voice":true},"command":"npm test","cwd":"/rig","reason":"run tests",
            "decisions":["accept","acceptForSession","decline"],"state":"open"}""",
        """{"kind":"other","id":"o1","answerable":{"now":"terminal","voice":false},"label":"Filendring","msg":"approve edit"}""",
    )

    @Test
    fun `a snapshot with every item, every pending kind and explicit nulls round-trips`() {
        val turns = "[" + turn("u1", 1, "[" + items.joinToString(",") + "]") + "," + turn("u2", 2, prompt = "null") + "]"
        val snap = """{"v":1,"t":"session.snapshot","reqId":"r1","sessionKey":"codex:b:th","addr":"t7","agent":"codex","rev":4,
            "info":$info,"turns":$turns,"earlier":12,"pending":null,
            "rows":[{"promptId":"p1","text":"hello","state":"sending","at":"2026-12-12T11:18:00Z"},
                    {"promptId":"p2","text":"x","cut":{"omitted":3},"state":"failed","error":"busy","by":"voice","at":"2026-12-12T11:18:00Z"}],
            "problem":"Cannot read the transcript: ENOENT"}"""
        assertRoundTripHost(snap)
        val m = host(snap) as HostMessage.SessionSnapshot
        assertEquals(Opt.Null, m.pending)
        assertEquals(Opt.Null, m.turns[1].prompt)
        assertEquals(Earlier.Count(12), m.earlier)
        assertEquals(Opt.Null, m.info.effort)
        assertEquals(Opt.Null, (m.turns[0].items[1] as Item.Thinking).md)
        assertEquals(12.0, (m.turns[0].items[2] as Item.Thinking).seconds!!, 0.0)
        assertEquals(mapOf(ToolKind.READ to 3, ToolKind.COMMAND to 2), (m.turns[0].items[4] as Item.Tools).counts)

        for (p in pendings) {
            assertRoundTripHost(snap.replace("\"pending\":null", "\"pending\":$p").replace("\"earlier\":12", "\"earlier\":\"unknown\""))
        }
        // An unasked snapshot after a rotation.
        assertRoundTripHost("""{"v":1,"t":"session.snapshot","sessionKey":"claude:new","replaces":"claude:old","addr":"t1","agent":"claude-code",
            "rev":0,"info":${info.replace("\"codex\"", "\"claude-code\"")},"turns":[],"earlier":0,"pending":null,"rows":[]}""")
    }

    @Test
    fun `required nulls must be there, and closed unions reject what they don't know`() {
        val base = """{"v":1,"t":"session.snapshot","sessionKey":"k","addr":"t1","agent":"codex","rev":0,"info":$info,"turns":[],"earlier":0,"pending":null,"rows":[]}"""
        host(base)
        rejected { host(base.replace(",\"pending\":null", "")) }
        rejected { host(base.replace("\"effort\":null,", "")) }
        rejected { host(base.replace("\"earlier\":0", "\"earlier\":\"many\"")) }
        rejected { host(base.replace("\"earlier\":0", "\"earlier\":-1")) }
        rejected { host(base.replace("\"rev\":0", "\"rev\":\"0\"")) }
        rejected { host(base.replace("\"agent\":\"codex\",\"rev\"", "\"agent\":\"pi\",\"rev\"")) }
        rejected { host(base.replace("\"turns\":[]", "\"turns\":[" + turn("u1", 1, """[{"key":"x","t":"hologram"}]""") + "]")) }
        rejected { host(base.replace("\"turns\":[]", "\"turns\":[" + turn("u1", 1, """[{"key":"x","t":"thinking"}]""") + "]")) }
        rejected { host(base.replace("\"turns\":[]", "\"turns\":[" + turn("u1", 0) + "]")) }
        rejected { host(base.replace("\"turns\":[]", "\"turns\":[" + turn("", 1) + "]")) }
        rejected { host(base.replace("\"turns\":[]", "\"turns\":[" + turn("u1", 1).replace(",\"prompt\":{\"text\":\"hello\"}", "") + "]")) }
        rejected { host(base.replace("\"turns\":[]", "\"turns\":[" + turn("u1", 1, """[{"key":"s","t":"sources","links":[{"url":"not a url"}]}]""") + "]")) }
        rejected { host(base.replace("\"turns\":[]", "\"turns\":[" + turn("u1", 1, """[{"key":"n","t":"notice","text":"${"x".repeat(4001)}","tone":"info","at":"t"}]""") + "]")) }
        rejected { host(base.replace("\"turns\":[]", "\"turns\":[" + turn("u1", 1, """[{"key":"x","t":"text","md":"a","cut":{"omitted":0}}]""") + "]")) }
        rejected { host(base.replace("\"pending\":null", """"pending":{"kind":"codex-command","id":"x","answerable":{"now":"maybe","voice":true},"command":"c","cwd":"/","decisions":[],"state":"open"}""")) }
        rejected { host(base.replace("\"rows\":[]", """"rows":[{"promptId":"p","text":"t","state":"lost","at":"t"}]""")) }
    }

    @Test
    fun `a patch keeps missing apart from null`() {
        val full = """{"v":1,"t":"session.patch","sessionKey":"k","rev":5,"turns":[{"full":${turn("u3", 3)}},
            {"id":"u2","head":{"live":false,"outcome":"aborted","prompt":null},"set":[${items[0]}],"drop":["notice:n1"],"order":["text:a"]}],
            "removed":["u0"],"info":$info,"pending":null,"rows":[],"earlier":"unknown","problem":null}"""
        assertRoundTripHost(full)
        val m = host(full) as HostMessage.SessionPatch
        assertEquals(Opt.Null, m.pending)
        assertEquals(Opt.Null, m.problem)
        assertTrue(m.turns!![0] is TurnPatch.Full)
        assertEquals(Opt.Null, (m.turns!![1] as TurnPatch.Edit).head!!.prompt)

        val bare = """{"v":1,"t":"session.patch","sessionKey":"k","rev":6}"""
        assertRoundTripHost(bare)
        val b = host(bare) as HostMessage.SessionPatch
        assertEquals(Opt.Absent, b.pending)
        assertEquals(Opt.Absent, b.problem)
        assertRoundTripHost("""{"v":1,"t":"session.patch","sessionKey":"k","rev":7,"pending":${pendings[4]},"problem":"Ikke koblet til herdr"}""")
        assertRoundTripHost("""{"v":1,"t":"session.patch","sessionKey":"k","rev":8,"turns":[{"id":"u2","head":{"workedMs":1000}}]}""")
        rejected { host("""{"v":1,"t":"session.patch","rev":6}""") }
        rejected { host("""{"v":1,"t":"session.patch","sessionKey":"k","rev":6,"turns":[{"id":""}]}""") }
    }

    @Test
    fun `page, answered, closed, settings, started`() {
        assertRoundTripHost("""{"v":1,"t":"session.page","reqId":"r2","sessionKey":"k","turns":[${turn("u0", 1)}],"earlier":0}""")
        assertRoundTripHost("""{"v":1,"t":"session.answered","reqId":"r3","ok":true,"sent":"Allow (accept)","outcome":"sent"}""")
        assertRoundTripHost("""{"v":1,"t":"session.answered","reqId":"r3","ok":false,"outcome":"gone","error":"request-gone"}""")
        for (r in listOf("no-session", "exited", "switched", "host")) assertRoundTripHost("""{"v":1,"t":"session.closed","sessionKey":"k","reason":"$r"}""")
        rejected { host("""{"v":1,"t":"session.closed","sessionKey":"k","reason":"bored"}""") }
        assertRoundTripHost("""{"v":1,"t":"host.settings","requireTap":true}""")
        rejected { host("""{"v":1,"t":"host.settings","requireTap":"yes"}""") }
        assertRoundTripHost("""{"v":1,"t":"term.started","reqId":"r4","addr":"t12","lineId":"hc:t12"}""")
        assertRoundTripHost("""{"v":1,"t":"term.started","reqId":"r4","addr":"t12"}""")
        assertRoundTripHost("""{"v":1,"t":"session.completions","reqId":"r5","items":[{"insert":"/compact","label":"compact","detail":"d","scope":"project"}]}""")
        assertRoundTripHost("""{"v":1,"t":"session.itemData","reqId":"r6","text":"full","cut":{"omitted":1}}""")
    }

    @Test
    fun `client session messages`() {
        assertRoundTripClient("""{"v":1,"t":"session.open","reqId":"r1","addr":"t7"}""")
        assertRoundTripClient("""{"v":1,"t":"session.open","reqId":"r1","addr":"t7","turns":50}""")
        rejected { client("""{"v":1,"t":"session.open","reqId":"r1","addr":"t7","turns":51}""") }
        rejected { client("""{"v":1,"t":"session.open","reqId":"r1","addr":"t7","turns":0}""") }
        assertRoundTripClient("""{"v":1,"t":"session.close","sessionKey":"k"}""")
        assertRoundTripClient("""{"v":1,"t":"session.earlier","reqId":"r","sessionKey":"k","before":"u1","turns":20}""")
        for (w in listOf("now", "steer", "queue")) {
            assertRoundTripClient("""{"v":1,"t":"session.prompt","reqId":"r","sessionKey":"k","promptId":"p","text":"hello","when":"$w"}""")
        }
        rejected { client("""{"v":1,"t":"session.prompt","reqId":"r","sessionKey":"k","promptId":"p","text":"","when":"now"}""") }
        rejected { client("""{"v":1,"t":"session.prompt","reqId":"r","sessionKey":"k","promptId":"p","text":"x","when":"later"}""") }
        for (a in listOf("edit", "discard", "send-now", "retry", "send-anyway")) {
            assertRoundTripClient("""{"v":1,"t":"session.queue","reqId":"r","sessionKey":"k","promptId":"p","action":"$a"}""")
        }
        val answers = listOf(
            """{"t":"choose","answers":[{"chosen":["A"],"other":"x"}]}""",
            """{"t":"permit","option":"allow-always","feedback":"f"}""",
            """{"t":"plan","decision":"approve-auto"}""",
            """{"t":"trust"}""",
            """{"t":"codex","decision":"acceptForSession"}""",
            """{"t":"codex","decision":"acceptWithExecpolicyAmendment"}""",
            """{"t":"codex","decision":"cancel"}""",
            """{"t":"dismiss"}""",
        )
        for (a in answers) assertRoundTripClient("""{"v":1,"t":"session.answer","reqId":"r","sessionKey":"k","requestId":"q","answer":$a}""")
        rejected { client("""{"v":1,"t":"session.answer","reqId":"r","sessionKey":"k","requestId":"q","answer":{"t":"codex","decision":"acceptEverything"}}""") }
        assertRoundTripClient("""{"v":1,"t":"session.interrupt","reqId":"r","sessionKey":"k"}""")
        assertRoundTripClient("""{"v":1,"t":"session.setting","reqId":"r","sessionKey":"k","setting":"model","value":"gpt-5.5","scope":"session"}""")
        rejected { client("""{"v":1,"t":"session.setting","reqId":"r","sessionKey":"k","setting":"colour","value":"x","scope":"session"}""") }
        assertRoundTripClient("""{"v":1,"t":"session.complete","reqId":"r","sessionKey":"k","trigger":"/","query":"co"}""")
        rejected { client("""{"v":1,"t":"session.complete","reqId":"r","sessionKey":"k","trigger":"#","query":"co"}""") }
        assertRoundTripClient("""{"v":1,"t":"session.item","reqId":"r","sessionKey":"k","turnId":"u1","key":"g:c1","callId":"c2"}""")
        assertRoundTripClient("""{"v":1,"t":"term.decide","reqId":"r","addr":"t7","requestId":"b:1:r7","decision":"approve"}""")
        rejected { client("""{"v":1,"t":"term.decide","reqId":"r","addr":"t7","requestId":"b:1:r7","decision":"maybe"}""") }
        assertRoundTripClient("""{"v":1,"t":"host.setting","reqId":"r","requireTap":false}""")
    }

    @Test
    fun `start, stop, focus and the new Term fields`() {
        assertRoundTripClient("""{"v":1,"t":"term.start","reqId":"r","machine":"mac","cwd":"/home/user/x","agent":"codex","spaceId":"s1","name":"fix","prompt":"hei"}""")
        assertRoundTripClient("""{"v":1,"t":"term.start","reqId":"r","cwd":"/home/user/x","agent":"shell"}""")
        rejected { client("""{"v":1,"t":"term.start","reqId":"r","cwd":"/x","agent":"gemini"}""") }
        rejected { client("""{"v":1,"t":"term.start","reqId":"r","agent":"claude"}""") }
        assertRoundTripClient("""{"v":1,"t":"term.stop","reqId":"r","addr":"t7","how":"kill"}""")
        assertRoundTripClient("""{"v":1,"t":"term.stop","reqId":"r","addr":"t7","how":"interrupt"}""")
        assertRoundTripClient("""{"v":1,"t":"ui.focus","rev":3,"view":"session","addr":"t7","lineId":"hc:t7","turnId":"u14","requestId":"b:1:r7","following":true}""")
        assertRoundTripClient("""{"v":1,"t":"ui.focus","rev":0,"view":"cos","lineId":"cos"}""")
        rejected { client("""{"v":1,"t":"ui.focus","rev":1,"view":"sideways"}""") }
        assertRoundTripClient("""{"v":1,"t":"claude.hook","reqId":"r","machine":"mac","action":"install"}""")
        assertRoundTripClient("""{"v":1,"t":"claude.hook","reqId":"r","action":"check"}""")
        assertRoundTripHost("""{"v":1,"t":"claude.hook.state","reqId":"r","machine":"mac","state":"refused","why":"settings.json is not JSON"}""")
        assertRoundTripClient("""{"v":1,"t":"term.start","reqId":"r","cwd":"/x","agent":"codex-plain"}""")
        rejected { client("""{"v":1,"t":"claude.hook","reqId":"r","action":"remove"}""") }

        val term = """{"v":1,"t":"workspace.patch","rev":4,"terms":[{"addr":"t7","machine":"x","agent":"codex","isAgent":true,"cwd":"/","attention":"blocked",
            "turn":2,"pinned":false,"session":"codex","request":{"id":"b:1:r7","kind":"codex-command","summary":"npm test","decidable":true}},
            {"addr":"t8","machine":"x","agent":"codex","isAgent":true,"cwd":"/","attention":"idle","turn":0,"pinned":false,
             "sessionWhy":"Codex started outside Gjetr. Start it as Codex (managed) for the session view."}]}"""
        assertRoundTripHost(term)
        val t = (host(term) as HostMessage.WorkspacePatch).terms!!
        assertEquals(SessionAgent.CODEX, t[0].session)
        assertEquals(true, t[0].request?.decidable)
        rejected { host(term.replace("\"decidable\":true", "\"decidable\":1")) }
    }
}
