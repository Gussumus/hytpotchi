package ru.hytpotchi.cosmetics;

import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.minecraft.client.CameraType;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Screenshot;
import ru.hytpotchi.cosmetics.core.Cosmetics;

/**
 * Для проверки мода: -Dhytpotchi.cosmetics.screenshot=<секунд> — через столько секунд в мире
 * снять игрока спереди и сзади (screenshots/cosmetics_*.png) и закрыть игру.
 * Мир для проверки нужно открыть вручную.
 */
final class TestShot {
	private TestShot() {}

	static void register() {
		registerViewer();
		String raw = System.getProperty("hytpotchi.cosmetics.screenshot");
		if (raw == null) {
			return;
		}
		int ticks = Integer.parseInt(raw.trim()) * 20;
		int[] inWorld = {0};
		// 1.17–1.18.1: создание мира в этих версиях устроено по-разному — мир открыть вручную
		ClientTickEvents.END_CLIENT_TICK.register(mc -> {
			if (mc.player == null || mc.level == null || inWorld[0] < 0) {
				return;
			}
			inWorld[0]++;
			if (inWorld[0] == 20) {
				mc.options.hideGui = true;
				mc.player.setXRot(-15);
				mc.options.setCameraType(CameraType.THIRD_PERSON_FRONT);
			}
			if (inWorld[0] == ticks) {
				shot(mc, "cosmetics_front.png");
				mc.options.setCameraType(CameraType.THIRD_PERSON_BACK);
			}
			if (inWorld[0] == ticks + 40) {
				shot(mc, "cosmetics_back.png");
				inWorld[0] = -1;
				mc.stop();
			}
		});
	}

	/**
	 * -Dhytpotchi.cosmetics.viewshot=<секунд>: через столько секунд в мире снять от первого лица,
	 * без интерфейса — так этот игрок видит других (screenshots/cosmetics_view.png). Для проверки
	 * косметики чужих игроков: тест лаунчера ставит двух игроков на сервере друг напротив друга.
	 */
	private static void registerViewer() {
		String raw = System.getProperty("hytpotchi.cosmetics.viewshot");
		if (raw == null) {
			return;
		}
		final int at = Integer.parseInt(raw.trim()) * 20;
		final int[] t = {0};
		ClientTickEvents.END_CLIENT_TICK.register(mc -> {
			if (mc.player == null || mc.level == null || t[0] < 0) {
				return;
			}
			t[0]++;
			if (t[0] == at - 10) {
				mc.options.hideGui = true;
			}
			if (t[0] == at) {
				shot(mc, "cosmetics_view.png");
				t[0] = -1;
			}
		});
	}

	private static void shot(Minecraft mc, String name) {
		Screenshot.grab(mc.gameDirectory, name, mc.getMainRenderTarget(), msg -> Cosmetics.log("Тестовый скриншот: " + msg.getString()));
	}
}
