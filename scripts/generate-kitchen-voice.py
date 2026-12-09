import asyncio
from pathlib import Path
import edge_tts

VOICE = "my-MM-NilarNeural"
OUT_DIR = Path("public/audio/kitchen-voice")
START_TABLE = 1
END_TABLE = 30

ONES = {
    1: "တစ်",
    2: "နှစ်",
    3: "သုံး",
    4: "လေး",
    5: "ငါး",
    6: "ခြောက်",
    7: "ခုနစ်",
    8: "ရှစ်",
    9: "ကိုး",
}


def number_to_burmese(n: int) -> str:
    if n < 1 or n > 100:
        raise ValueError("Number must be between 1 and 100")
    if n == 100:
        return "တစ်ရာ"
    if n < 10:
        return ONES[n]
    if n == 10:
        return "တစ်ဆယ်"
    if n < 20:
        return f"ဆယ့်{ONES[n % 10]}"

    tens, rem = divmod(n, 10)
    if rem == 0:
        return f"{ONES[tens]}ဆယ်"
    return f"{ONES[tens]}ဆယ့်{ONES[rem]}"


def build_table_phrase(table_num: int) -> str:
    spoken_num = number_to_burmese(table_num)
    return f"တေ့ဗယ်လ် နံပါတ် {spoken_num} မှာ အော်ဒါ လက်ခံရရှိပါတယ်ရှင်။"


async def synth(text: str, out_file: Path, sem: asyncio.Semaphore) -> None:
    async with sem:
        communicate = edge_tts.Communicate(text, VOICE)
        await communicate.save(str(out_file))


async def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    sem = asyncio.Semaphore(5)

    tasks = [
        synth(
            "အော်ဒါ အသစ် လက်ခံရရှိပါတယ်ရှင်။",
            OUT_DIR / "order-received.mp3",
            sem,
        )
    ]

    for n in range(START_TABLE, END_TABLE + 1):
        out_file = OUT_DIR / f"table-{n:03d}.mp3"
        tasks.append(synth(build_table_phrase(n), out_file, sem))

    await asyncio.gather(*tasks)
    print(f"Generated {END_TABLE - START_TABLE + 1} table clips + fallback in {OUT_DIR}")


if __name__ == "__main__":
    asyncio.run(main())
