/* Chess Coach by Codeda. */
package com.codeda.chesscoach;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BubblePlugin.class);   // must come before super.onCreate
        super.onCreate(savedInstanceState);
    }

    /** The bubble brings the app to the front again: tell the web part there is something to read. */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        BubblePlugin.ping();
    }
}
