import {MovingField} from '../streaming/moving-field.mjs';
import {StockVehicleSource} from './stock-source.mjs';
import {stockExteriorPressureGains} from './stock-pressure.mjs';

// Bind one already prepared player voice to an offline field. The caller
// supplies normalised controls and independent engine and exhaust transforms.
export class PreparedPlayerField {
  constructor({work,voice,instance,generation,search}) {
    if (!(voice instanceof StockVehicleSource)||voice.npc||voice.frame!==0)
      throw new Error('fresh player voice required');
    const model=voice.vehicle.model;
    const roles=['engine','exhaust'].map(role=>'stock:'+model+':'+role);
    const gains=Object.values(stockExteriorPressureGains(roles));
    this.model=model;
    this.voice=voice;
    this.dry=[new Float32Array(512),new Float32Array(512)];
    this.field=new MovingField({bank:work,instance,generation,gains,search});
    this.ended=false;
  }

  process(state,now,model,controls,{drain=false}={}) {
    if (model!==this.model||!this.field.accepts(state,now)||(!drain&&(this.ended||controls?.running!==true)))
      return this.field.withdraw();
    try {
      const before=performance.now();
      if (drain) {
        this.ended=true;
        for (const samples of this.dry) samples.fill(0);
      } else {
        this.voice.renderInto(controls,this.dry[0],this.dry[1],512);
      }
      const prepared=performance.now();
      const result=this.field.render(state,now,this.dry);
      if (result) {
        result.sourceMs=prepared-before;
        result.fieldMs=performance.now()-prepared;
      }
      return result;
    } catch (error) {
      this.field.withdraw();
      throw error;
    }
  }
}
