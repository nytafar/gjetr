package no.nyta.gjetrlive.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test

/**
 * The spec-04 additions (4.1-4.4), from the spec's shapes. fixtures/protocol, once the host track adds
 * its files, is checked by ProtocolTest; these pin the Kotlin side meanwhile.
 */
class HerdrProtocolTest {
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

    private val fullTerm = """{"addr":"mac/t7","machine":"mac","name":"review","title":"✳ Review","agent":"claude-code",
        "isAgent":true,"cwd":"/Users/lasse/code/x","where":"x / review","parent":"t1","spaceId":"s1","tabId":"tab2",
        "status":{"state":"blocked","kind":"permission","msg":"approve Bash: rm -rf build"},"attention":"blocked",
        "turn":4,"seenTurn":3,"pinned":true,"statusAt":"2026-12-12T14:00:00.000Z","lineId":"hc:mac/t7",
        "session":"claude-code","size":{"cols":120,"rows":40}}"""
    private val shell = """{"addr":"t9","machine":"lasse-x1","isAgent":false,"cwd":"/home/lasse","attention":"idle","turn":0,"pinned":false}"""

    @Test
    fun `hello and welcome features`() {
        assertRoundTripClient("""{"v":1,"t":"hello","protocols":[1],"app":{"name":"a","version":"1"},"features":["workspace","term"]}""")
        assertRoundTripClient("""{"v":1,"t":"hello","protocols":[1],"app":{"name":"a","version":"1"}}""")
        // Unknown names are valid on the wire (the host just doesn't turn them on); only the shape is checked.
        assertRoundTripClient("""{"v":1,"t":"hello","protocols":[1],"app":{"name":"a","version":"1"},"features":["telepathy"]}""")
        rejected { client("""{"v":1,"t":"hello","protocols":[1],"app":{"name":"a","version":"1"},"features":[""]}""") }
        rejected { client("""{"v":1,"t":"hello","protocols":[1],"app":{"name":"a","version":"1"},"features":"workspace"}""") }
        val long = "x".repeat(41)
        rejected {
            host("""{"v":1,"t":"welcome","protocol":1,"host":{"id":"h","name":"x","version":"0"},
            "mediaPlan":{"kind":"webrtc","dataChannels":["oai-events"]},"limits":{"linkGraceMs":30000},
            "snapshot":{"lines":[],"calls":[]},"features":["$long"]}""")
        }
        val welcome = """{"v":1,"t":"welcome","protocol":1,"host":{"id":"h","name":"lasse-x1","version":"0"},
            "mediaPlan":{"kind":"webrtc","dataChannels":["oai-events"]},"limits":{"linkGraceMs":30000},
            "snapshot":{"lines":[],"calls":[]},"features":["workspace","term","something-new"]}"""
        assertRoundTripHost(welcome)
        assertEquals(listOf("workspace", "term", "something-new"), (host(welcome) as HostMessage.Welcome).features)
        assertRoundTripHost("""{"v":1,"t":"ack","reqId":"r1"}""")
        rejected { host("""{"v":1,"t":"ack","reqId":""}""") }
    }

    @Test
    fun `workspace with every field and a minimal shell`() {
        val text = """{"v":1,"t":"workspace","rev":3,
            "machines":[{"name":"lasse-x1","state":"local"},{"name":"mac","state":"connected"},{"name":"oma","state":"unreachable","why":"no route"}],
            "spaces":[{"id":"s1","name":"hvelv","folder":"/home/lasse/hvelv","tabs":[{"id":"tab1","name":"","terminals":["t1","mac/t7"]}]}],
            "terms":[$fullTerm,$shell]}"""
        assertRoundTripHost(text)
        val ws = host(text) as HostMessage.Workspace
        assertEquals(MachineState.UNREACHABLE, ws.machines[2].state)
        assertEquals("no route", ws.machines[2].why)
        val t = ws.terms[0]
        assertEquals(TermAttention.BLOCKED, t.attention)
        assertEquals("approve Bash: rm -rf build", t.status?.msg)
        assertEquals(TermSize(120, 40), t.size)
        assertEquals(SessionFormat.CLAUDE_CODE, t.session)
        assertEquals(false, ws.terms[1].isAgent)
    }

    @Test
    fun `workspace patch and sync`() {
        assertRoundTripHost("""{"v":1,"t":"workspace.patch","rev":4,"terms":[$shell],"removed":["t3"]}""")
        assertRoundTripHost("""{"v":1,"t":"workspace.patch","rev":5,"machines":[{"name":"oma","state":"connected"}],"spaces":[]}""")
        assertRoundTripHost("""{"v":1,"t":"workspace.patch","rev":6}""")
        assertRoundTripClient("""{"v":1,"t":"workspace.sync"}""")
    }

    @Test
    fun `bad workspace is rejected`() {
        rejected { host("""{"v":1,"t":"workspace","rev":"3","machines":[],"spaces":[],"terms":[]}""") }
        rejected { host("""{"v":1,"t":"workspace","rev":3,"machines":[{"name":"x","state":"asleep"}],"spaces":[],"terms":[]}""") }
        rejected { host("""{"v":1,"t":"workspace","rev":3,"machines":[],"spaces":[],"terms":[${shell.replace("\"idle\"", "\"waiting\"")}]}""") }
        rejected { host("""{"v":1,"t":"workspace","rev":3,"machines":[],"spaces":[],"terms":[${shell.replace("\"pinned\":false", "\"pinned\":\"no\"")}]}""") }
        rejected { host("""{"v":1,"t":"workspace","rev":3,"machines":[],"spaces":[],"terms":[${shell.replace(",\"isAgent\":false", "")}]}""") }
        rejected { host("""{"v":1,"t":"workspace","rev":3,"machines":[],"spaces":[],"terms":[${shell.replace("\"turn\":0", "\"turn\":1.5")}]}""") }
        rejected { host("""{"v":1,"t":"workspace","rev":3,"machines":[],"spaces":[],"terms":[${shell.replace("\"t9\"", "\"\"")}]}""") }
        rejected { host("""{"v":1,"t":"workspace","rev":3,"machines":[],"spaces":[{"id":"s","name":"n","folder":"/","tabs":[{"id":"t","name":""}]}],"terms":[]}""") }
        rejected { host("""{"v":1,"t":"workspace","rev":3,"machines":[],"spaces":[],"terms":[${fullTerm.replace("\"claude-code\",\"size\"", "\"codex\",\"size\"")}]}""") }
        rejected { host("""{"v":1,"t":"workspace.patch","rev":-1}""") }
        rejected { host("""{"v":1,"t":"workspace","rev":3,"spaces":[],"terms":[]}""") }
    }

    @Test
    fun `looking and mark`() {
        assertRoundTripClient("""{"v":1,"t":"term.looking","addr":"t7","looking":true}""")
        assertRoundTripClient("""{"v":1,"t":"term.mark","reqId":"r1","addr":"t7","unread":true}""")
        assertRoundTripClient("""{"v":1,"t":"term.mark","reqId":"r1","addr":"mac/t7","pinned":false}""")
        assertRoundTripClient("""{"v":1,"t":"term.mark","reqId":"r1","addr":"t7","unread":true,"pinned":true}""")
        rejected { client("""{"v":1,"t":"term.mark","reqId":"r1","addr":"t7","unread":false}""") }
        rejected { client("""{"v":1,"t":"term.mark","addr":"t7","pinned":true}""") }
        rejected { client("""{"v":1,"t":"term.looking","addr":"t7","looking":"true"}""") }
        rejected { client("""{"v":1,"t":"term.looking","addr":"","looking":true}""") }
    }

    @Test
    fun `attach, attached, detach, closed`() {
        assertRoundTripClient("""{"v":1,"t":"term.attach","reqId":"r1","addr":"t7","cols":48,"rows":30,"observe":false}""")
        assertRoundTripClient("""{"v":1,"t":"term.attach","reqId":"r1","addr":"t7","cols":48,"rows":30,"observe":true,"history":10000}""")
        assertRoundTripHost("""{"v":1,"t":"term.attached","reqId":"r1","streamId":1,"addr":"t7","observe":false,"automaticInput":true,"resizeNotifications":false}""")
        assertRoundTripHost("""{"v":1,"t":"term.attached","reqId":"r1","streamId":4294967295,"addr":"t7","observe":true,"automaticInput":false,"resizeNotifications":true}""")
        assertRoundTripClient("""{"v":1,"t":"term.detach","streamId":1}""")
        assertRoundTripHost("""{"v":1,"t":"term.closed","streamId":1,"reason":"lost"}""")

        val exited = """{"v":1,"t":"term.closed","streamId":1,"reason":"exited","exitCode":0,"signal":null}"""
        assertRoundTripHost(exited)
        val closed = host(exited) as HostMessage.TermClosed
        assertEquals(0, closed.exit)
        assertEquals(OrNull.Null, closed.signal)
        assertNull(closed.signalName)
        assertRoundTripHost("""{"v":1,"t":"term.closed","streamId":2,"reason":"killed","exitCode":null,"signal":"SIGKILL"}""")
        assertEquals("SIGKILL", (host("""{"v":1,"t":"term.closed","streamId":2,"reason":"killed","signal":"SIGKILL"}""") as HostMessage.TermClosed).signalName)
    }

    @Test
    fun `bad stream messages are rejected`() {
        rejected { client("""{"v":1,"t":"term.attach","reqId":"r1","addr":"t7","cols":0,"rows":30,"observe":false}""") }
        rejected { client("""{"v":1,"t":"term.attach","reqId":"r1","addr":"t7","cols":48,"rows":65536,"observe":false}""") }
        rejected { client("""{"v":1,"t":"term.attach","reqId":"r1","addr":"t7","cols":48,"rows":30,"observe":false,"history":10001}""") }
        rejected { client("""{"v":1,"t":"term.attach","reqId":"r1","addr":"t7","cols":"48","rows":30,"observe":false}""") }
        rejected { client("""{"v":1,"t":"term.attach","reqId":"r1","addr":"t7","cols":48,"rows":30}""") }
        rejected { client("""{"v":1,"t":"term.detach","streamId":0}""") }
        rejected { client("""{"v":1,"t":"term.detach","streamId":"1"}""") }
        rejected { host("""{"v":1,"t":"term.attached","reqId":"r1","streamId":0,"addr":"t7","observe":false,"automaticInput":false,"resizeNotifications":false}""") }
        rejected { host("""{"v":1,"t":"term.attached","reqId":"r1","streamId":4294967296,"addr":"t7","observe":false,"automaticInput":false,"resizeNotifications":false}""") }
        rejected { host("""{"v":1,"t":"term.attached","reqId":"r1","streamId":1,"addr":"t7","observe":false,"automaticInput":false}""") }
        rejected { host("""{"v":1,"t":"term.closed","streamId":1,"reason":"exited","exitCode":"0"}""") }
        rejected { host("""{"v":1,"t":"term.closed","streamId":1,"reason":"killed","signal":9}""") }
        rejected { host("""{"v":1,"t":"term.closed","streamId":1}""") }
    }
}
