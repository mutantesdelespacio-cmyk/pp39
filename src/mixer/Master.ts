/**
 * TASCAM 244 Master Section (Spec 8.6):
 * Controls main L/R level affecting Line Out, REMIX monitoring,
 * and main-bus recording level.
 */
export class MasterSection {
  private masterFader = 0.7;
  private smoothedMasterFader = 0.7;
  private cachedMasterGain = 1.0;
  private readonly outScratch = { masterL: 0, masterR: 0, masterGain: 1.0 };

  public setMasterFader(value: number, immediate = false): void {
    this.masterFader = Math.max(0, Math.min(1, value));
    if (immediate) {
      this.smoothedMasterFader = this.masterFader;
      this.cachedMasterGain =
        this.smoothedMasterFader <= 0.005 ? 0 : Math.pow(this.smoothedMasterFader / 0.7, 1.8);
    }
  }

  public getMasterFader(): number {
    return this.masterFader;
  }

  public processSample(busL: number, busR: number): { masterL: number; masterR: number; masterGain: number } {
    if (this.smoothedMasterFader !== this.masterFader) {
      const diff = this.masterFader - this.smoothedMasterFader;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedMasterFader = this.masterFader;
      } else {
        this.smoothedMasterFader += diff * 0.015;
      }
      this.cachedMasterGain =
        this.smoothedMasterFader <= 0.005 ? 0 : Math.pow(this.smoothedMasterFader / 0.7, 1.8);
    }

    const g = this.cachedMasterGain;
    const out = this.outScratch;
    out.masterL = busL * g;
    out.masterR = busR * g;
    out.masterGain = g;
    return out;
  }
}
