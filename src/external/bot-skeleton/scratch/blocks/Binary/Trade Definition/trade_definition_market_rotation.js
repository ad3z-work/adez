import { localize } from '@deriv-com/translations';
import { excludeOptionFromContextMenu, modifyContextMenu } from '../../../utils';
import { OPEN_MARKET_ROTATION } from '../../../../services/tradeEngine/utils/market-rotation';

export const MARKET_ROTATION_BLOCK = 'trade_definition_market_rotation';

window.Blockly.Blocks[MARKET_ROTATION_BLOCK] = {
    init() {
        const colours = window.Blockly.Colours.Special1;
        this.jsonInit({
            message0: localize('Market rotation: {{ mode }}', { mode: '%1' }),
            args0: [{
                type: 'field_dropdown',
                name: 'ROTATION_MODE',
                options: [[localize('Off'), 'OFF'], [localize('On'), 'ON']],
            }],
            colour: colours.colour,
            colourSecondary: colours.colourSecondary,
            colourTertiary: colours.colourTertiary,
            previousStatement: null,
            nextStatement: null,
            tooltip: localize('Choose which markets the bot rotates through after settled trades.'),
        });
        const settings = new window.Blockly.FieldDropdown([[localize('Configure…'), 'CONFIGURE']]);
        settings.showEditor_ = () => {
            if (this.workspace === window.Blockly.derivWorkspace) {
                window.dispatchEvent(new Event(OPEN_MARKET_ROTATION));
            }
        };
        this.inputList[0].appendField(settings);
        this.setMovable(false);
        this.setDeletable(false);
    },
    customContextMenu(menu) {
        excludeOptionFromContextMenu(menu, [localize('Enable Block'), localize('Disable Block')]);
        modifyContextMenu(menu);
    },
};

window.Blockly.JavaScript.javascriptGenerator.forBlock[MARKET_ROTATION_BLOCK] = () => '';
