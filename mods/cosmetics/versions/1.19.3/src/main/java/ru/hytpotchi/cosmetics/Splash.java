package ru.hytpotchi.cosmetics;

import com.mojang.blaze3d.platform.NativeImage;
import java.io.InputStream;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientLifecycleEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Screenshot;
import net.minecraft.client.renderer.texture.DynamicTexture;
import net.minecraft.resources.ResourceLocation;

/**
 * Заставка Hytpotchi вместо логотипа Mojang на экране загрузки игры. Игра берёт логотип из текстуры
 * textures/gui/title/mojangstudios.png — после её регистрации (в конструкторе Minecraft) подменяем
 * текстуру своей (assets/hytpotchi_cosmetics/textures/splash.png, рисует mods/cosmetics/splash/Splash.java)
 * и ставим тёмный фон вместо красного. Выключить: -Dhytpotchi.splash=false
 */
public final class Splash {
	private Splash() {}

	static boolean enabled() {
		return !"false".equals(System.getProperty("hytpotchi.splash"));
	}

	static void install() {
		if (enabled()) {
			ClientLifecycleEvents.CLIENT_STARTED.register(Splash::apply);
		}
		// И при выключенной заставке мода: так проверяется заставка из лаунчера (подменённый jar игры)
		registerTestShot();
	}

	/** Для проверки: -Dhytpotchi.splash.shot — снимок экрана загрузки в screenshots/splash.png */
	private static void registerTestShot() {
		if (System.getProperty("hytpotchi.splash.shot") == null) {
			return;
		}
		int[] ticks = {0};
		ClientTickEvents.END_CLIENT_TICK.register(mc -> {
			if (mc.getOverlay() != null && ticks[0] >= 0 && ++ticks[0] == 20) {
				Screenshot.grab(mc.gameDirectory, "splash.png", mc.getMainRenderTarget(), msg -> System.out.println("[Hytpotchi] " + msg.getString()));
				ticks[0] = -1;
			}
		});
	}

	/** Подменить логотип (на главном потоке, когда текстуры игры уже зарегистрированы) */
	static void apply(Minecraft mc) {
		try (InputStream in = Splash.class.getResourceAsStream("/assets/hytpotchi_cosmetics/textures/splash.png")) {
			if (in == null) {
				return;
			}
			DynamicTexture texture = new DynamicTexture(NativeImage.read(in));
			texture.setFilter(true, false);
			mc.getTextureManager().register(new ResourceLocation("minecraft", "textures/gui/title/mojangstudios.png"), texture);
			mc.options.darkMojangStudiosBackground().set(true);
		} catch (Exception e) {
			System.err.println("[Hytpotchi] Заставка не подключена: " + e);
		}
	}
}
