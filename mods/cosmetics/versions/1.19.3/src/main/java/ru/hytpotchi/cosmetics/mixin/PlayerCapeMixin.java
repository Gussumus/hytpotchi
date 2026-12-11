package ru.hytpotchi.cosmetics.mixin;

import net.minecraft.client.player.AbstractClientPlayer;
import net.minecraft.resources.ResourceLocation;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import ru.hytpotchi.cosmetics.CosmeticsClient;

/**
 * Анимированный плащ Plus: игра спрашивает у игрока текстуру плаща (и ею же рисует элитры без своей
 * текстуры) — отдаём нынешний кадр. Дальше плащ рисует сама игра, с колыханием.
 */
@Mixin(AbstractClientPlayer.class)
abstract class PlayerCapeMixin {
	@Inject(method = "getCloakTextureLocation", at = @At("HEAD"), cancellable = true)
	private void hytpotchi$animatedCape(CallbackInfoReturnable<ResourceLocation> cir) {
		ResourceLocation frame = CosmeticsClient.animatedCape(((AbstractClientPlayer) (Object) this).getGameProfile().getName());
		if (frame != null) {
			cir.setReturnValue(frame);
		}
	}
}
