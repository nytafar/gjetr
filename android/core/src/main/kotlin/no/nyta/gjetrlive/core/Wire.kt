// Small wire helpers shared by the spec-05 types: a tri-state for `T | null` fields (so an explicit
// JSON null survives a round trip under `explicitNulls = false`), numbers that keep their JSON form,
// and `number | 'unknown'`.
package no.nyta.gjetrlive.core

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

/**
 * A field that may be a value or an explicit JSON `null`, and (as an optional property with the default
 * [Absent]) also missing. A required `x: T | null` is `val x: Opt<T>` without a default; an optional
 * `x?: T | null` is `val x: Opt<T> = Opt.Absent`. Read it with [orNull].
 */
@Serializable(with = OptSerializer::class)
sealed interface Opt<out T> {
    data object Absent : Opt<Nothing>
    data object Null : Opt<Nothing>
    data class Some<T>(val value: T) : Opt<T>

    val orNull: T? get() = (this as? Some<T>)?.value
    val present: Boolean get() = this !is Absent

    companion object {
        fun <T> of(value: T?): Opt<T> = if (value == null) Null else Some(value)
    }
}

class OptSerializer<T>(private val inner: KSerializer<T>) : KSerializer<Opt<T>> {
    @OptIn(ExperimentalSerializationApi::class)
    override val descriptor: SerialDescriptor = SerialDescriptor("no.nyta.gjetrlive.core.Opt", inner.descriptor)

    override fun serialize(encoder: Encoder, value: Opt<T>) {
        when (value) {
            is Opt.Some -> encoder.encodeSerializableValue(inner, value.value)
            else -> (encoder as JsonEncoder).encodeJsonElement(JsonNull)
        }
    }

    override fun deserialize(decoder: Decoder): Opt<T> {
        val d = decoder as JsonDecoder
        val e = d.decodeJsonElement()
        return if (e is JsonNull) Opt.Null else Opt.Some(d.json.decodeFromJsonElement(inner, e))
    }
}

/**
 * A JSON number (`z.number()`), rejected when quoted. An integral value is written without a fraction,
 * as JavaScript writes it, so `12` comes back as `12` and not `12.0`.
 */
internal object StrictDouble : KSerializer<Double> {
    override val descriptor = PrimitiveSerialDescriptor("StrictDouble", PrimitiveKind.DOUBLE)
    override fun serialize(encoder: Encoder, value: Double) {
        if (value.isFinite() && value == Math.floor(value) && Math.abs(value) < 9.0e15) encoder.encodeLong(value.toLong())
        else encoder.encodeDouble(value)
    }
    override fun deserialize(decoder: Decoder): Double {
        val p = (decoder as? JsonDecoder)?.decodeJsonElement() as? JsonPrimitive ?: return decoder.decodeDouble()
        if (p.isString) throw SerializationException("expected a number, got a string")
        return p.doubleOrNull ?: throw SerializationException("expected a number, got ${p.content}")
    }
}

/** `earlier: number | 'unknown'`: how many older turns the host has, or that it doesn't know. */
@Serializable(with = Earlier.Serializer::class)
sealed interface Earlier {
    data class Count(val n: Int) : Earlier {
        init { require(n >= 0) { "earlier must be >= 0" } }
    }
    data object Unknown : Earlier

    /** Whether "Load earlier turns" has anything to fetch. */
    val more: Boolean get() = this is Unknown || (this is Count && n > 0)

    object Serializer : KSerializer<Earlier> {
        override val descriptor = PrimitiveSerialDescriptor("Earlier", PrimitiveKind.STRING)
        override fun serialize(encoder: Encoder, value: Earlier) = when (value) {
            is Count -> encoder.encodeInt(value.n)
            Unknown -> encoder.encodeString("unknown")
        }
        override fun deserialize(decoder: Decoder): Earlier {
            val p = (decoder as JsonDecoder).decodeJsonElement() as? JsonPrimitive
                ?: throw SerializationException("earlier: expected a number or 'unknown'")
            if (p.isString) {
                if (p.content == "unknown") return Unknown
                throw SerializationException("earlier: expected a number or 'unknown'")
            }
            val n = p.intOrNull ?: throw SerializationException("earlier: expected an integer")
            if (n < 0) throw SerializationException("earlier must be >= 0")
            return Count(n)
        }
    }
}
